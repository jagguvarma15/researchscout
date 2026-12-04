# Host-process lifecycle for the local stack: Postgres (repo-local data dir), Kafka, the
# streaming pipeline, the API, and the web app all run as plain processes - no containers.
# `make` alone lists the targets.
SHELL := /bin/bash

PG_VER  ?= 17
PG_BIN  := $(shell brew --prefix postgresql@$(PG_VER) 2>/dev/null)/bin
LOCAL   := $(CURDIR)/.local
PGDATA  := $(LOCAL)/pgdata
LOG     := $(LOCAL)/log
RUN     := $(LOCAL)/run
DB_USER := researchscout
DB_NAME := researchscout

KAFKA_BIN  := $(shell brew --prefix kafka 2>/dev/null)/bin
KAFKA_DATA := $(LOCAL)/kafka-logs
KAFKA_CONF := $(LOCAL)/kafka/server.properties
KAFKA_HEAP ?= -Xmx512m -Xms128m

.DEFAULT_GOAL := help
.PHONY: help setup start stop restart up status logs seed digest scheduler kafka-start \
        kafka-stop deploy-verify backup release check clean

# The shell half of start/stop/status, shared by every lifecycle target through
# `eval "$$STACK_LIB"`. Written for the bash 3.2 that macOS ships. What it guarantees:
#
# - Every service is launched as the leader of its own process group, and stopped by
#   signalling the group. `uv run` and `astro dev` are wrappers around the real process;
#   signalling only the recorded pid used to leave the child holding the port.
# - Stopping is TERM first, a per-service grace period, then KILL, with a line for each step.
# - A pid file is trusted only while the process it names still looks like that service, so
#   a recycled pid is never signalled.
# - Ports are swept by listener only. `lsof -i :PORT` also lists clients, which is how the
#   old stop could kill a browser that had a connection open to the web app.
# - Ctrl-C during `make start` stops whatever that run had started, newest first.
define STACK_LIB
say() { printf '%s  %-9s %s\n' "$$(date +%H:%M:%S)" "$$1" "$$2"; }

fail() {
  say "$$1" "FAILED: $$2"
  if [ -n "$$3" ] && [ -s "$(LOG)/$$3" ]; then
    echo "          last lines of $(LOG)/$$3:"
    tail -n 12 "$(LOG)/$$3" | sed 's/^/            /'
  fi
}

listeners() { lsof -nP -tiTCP:"$$1" -sTCP:LISTEN 2>/dev/null | tr '\n' ' ' | sed 's/ *$$//'; }
name_of() { ps -o comm= -p "$$1" 2>/dev/null | awk -F/ '{print $$NF}'; }
uptime_of() { ps -o etime= -p "$$1" 2>/dev/null | tr -d ' '; }
tree_alive() { kill -0 "$$1" 2>/dev/null || kill -0 -- "-$$1" 2>/dev/null; }

marker_of() {
  case "$$1" in
    api) echo "scout serve api" ;;
    stream) echo "scout stream serve" ;;
    web) echo "astro" ;;
    kafka) echo "kafka" ;;
  esac
}

# The pid a service's pid file names, if that process is alive and still is the service.
# Prints nothing otherwise, and drops the stale file.
owned_pid() {
  local file="$(RUN)/$$1.pid" pid
  [ -f "$$file" ] || return 0
  pid="$$(cat "$$file" 2>/dev/null)"
  if [ -n "$$pid" ] && kill -0 "$$pid" 2>/dev/null \
    && ps -o command= -p "$$pid" 2>/dev/null | grep -q -- "$$(marker_of "$$1")"; then
    echo "$$pid"
  else
    rm -f "$$file"
  fi
}

# Signal a process and everything under it: its group when it leads one, else its children.
signal_tree() {
  local sig="$$1" pid="$$2" pgid
  pgid="$$(ps -o pgid= -p "$$pid" 2>/dev/null | tr -d ' ')"
  if [ "$$pgid" = "$$pid" ]; then
    kill "-$$sig" -- "-$$pid" 2>/dev/null
  else
    pkill "-$$sig" -P "$$pid" 2>/dev/null
    kill "-$$sig" "$$pid" 2>/dev/null
  fi
  return 0
}

# TERM, wait up to the grace period, then KILL. Returns 1 only if the tree outlived KILL.
terminate() {
  local name="$$1" pid="$$2" grace="$$3" t0=$$SECONDS
  signal_tree TERM "$$pid"
  while tree_alive "$$pid" && [ $$((SECONDS - t0)) -lt "$$grace" ]; do sleep 0.2; done
  if tree_alive "$$pid"; then
    say "$$name" "still running after $${grace}s - sending KILL"
    signal_tree KILL "$$pid"
    sleep 0.5
  fi
  ! tree_alive "$$pid"
}

# Anything still listening on a service's port after its own process is gone: a leftover
# from an earlier run or a server started by hand. Named before it is stopped.
sweep_port() {
  local name="$$1" port="$$2" pid
  for pid in $$(listeners "$$port"); do
    say "$$name" "port $$port is still held by pid $$pid ($$(name_of "$$pid")) - stopping it"
    if terminate "$$name" "$$pid" 5; then
      say "$$name" "port $$port released"
    else
      say "$$name" "FAILED: pid $$pid would not die"
    fi
  done
}

stop_service() {
  local name="$$1" port="$$2" grace="$$3" pid t0=$$SECONDS
  pid="$$(owned_pid "$$name")"
  if [ -n "$$pid" ]; then
    say "$$name" "stopping (pid $$pid)"
    if terminate "$$name" "$$pid" "$$grace"; then
      say "$$name" "stopped ($$((SECONDS - t0))s)"
    else
      say "$$name" "FAILED: pid $$pid would not die"
    fi
  else
    say "$$name" "not running"
  fi
  rm -f "$(RUN)/$$name.pid"
  if [ -n "$$port" ]; then sweep_port "$$name" "$$port"; fi
}

stop_postgres() {
  local t0=$$SECONDS
  if ! "$(PG_BIN)/pg_ctl" -D "$(PGDATA)" status >/dev/null 2>&1; then
    say postgres "not running"
    return 0
  fi
  say postgres "stopping"
  if "$(PG_BIN)/pg_ctl" -D "$(PGDATA)" stop -m fast -w -t 20 >/dev/null 2>&1; then
    say postgres "stopped ($$((SECONDS - t0))s)"
  else
    say postgres "fast shutdown did not finish in 20s - forcing"
    "$(PG_BIN)/pg_ctl" -D "$(PGDATA)" stop -m immediate -w -t 10 >/dev/null 2>&1 \
      && say postgres "stopped" || say postgres "FAILED: could not stop - see $(LOG)/postgres.log"
  fi
}

init_postgres() {
  [ -d "$(PGDATA)" ] && return 0
  "$(PG_BIN)/initdb" -D "$(PGDATA)" -U $(DB_USER) --auth=trust --encoding=UTF8 >/dev/null \
    && say postgres "initialized $(PGDATA)"
}

init_kafka() {
  mkdir -p "$(LOCAL)/kafka" "$(KAFKA_DATA)"
  sed "s|@KAFKA_DATA@|$(KAFKA_DATA)|" config/kafka/server.properties.template > "$(KAFKA_CONF)"
  [ -f "$(KAFKA_DATA)/meta.properties" ] && return 0
  "$(KAFKA_BIN)/kafka-storage" format --standalone \
    -t "$$("$(KAFKA_BIN)/kafka-storage" random-uuid)" -c "$(KAFKA_CONF)" >/dev/null \
    && say kafka "initialized $(KAFKA_DATA)"
}

start_postgres() {
  local t0=$$SECONDS holder applied
  if "$(PG_BIN)/pg_ctl" -D "$(PGDATA)" status >/dev/null 2>&1; then
    say postgres "already running on :5432"
  else
    holder="$$(listeners 5432)"
    if [ -n "$$holder" ]; then
      say postgres "FAILED: port 5432 belongs to another Postgres (pid $$holder) - stop it or point RS_DATABASE_URL elsewhere"
      return 1
    fi
    init_postgres || { say postgres "FAILED: could not initialize $(PGDATA)"; return 1; }
    say postgres "starting"
    # Postgres refuses to start under an unset locale ("postmaster became multithreaded
    # during startup"), which is what a shell without LANG hands it.
    if ! LC_ALL="$${LC_ALL:-$${LANG:-en_US.UTF-8}}" "$(PG_BIN)/pg_ctl" -D "$(PGDATA)" \
      -l "$(LOG)/postgres.log" -w -t 30 start >/dev/null 2>&1; then
      fail postgres "did not start" postgres.log
      return 1
    fi
    STARTED="postgres $$STARTED"
    say postgres "up on :5432 ($$((SECONDS - t0))s)"
  fi
  if ! "$(PG_BIN)/psql" -h localhost -U $(DB_USER) -d postgres -tAc \
    "SELECT 1 FROM pg_database WHERE datname='$(DB_NAME)'" 2>/dev/null | grep -q 1; then
    "$(PG_BIN)/createdb" -h localhost -U $(DB_USER) $(DB_NAME) \
      || { say database "FAILED: could not create $(DB_NAME)"; return 1; }
    say database "created $(DB_NAME)"
  fi
  say database "applying migrations"
  if ! uv run scout db upgrade > "$(LOG)/migrate.log" 2>&1; then
    fail database "migration failed" migrate.log
    return 1
  fi
  applied="$$(grep -c 'Running upgrade' "$(LOG)/migrate.log")"
  if [ "$$applied" -gt 0 ]; then
    say database "applied $$applied migration(s)"
  else
    say database "schema already current"
  fi
}

# Run a command in the background as the leader of a new process group, detached from the
# terminal, appending to the service's log and recording its pid.
launch() {
  local name="$$1" dir="$$2"
  shift 2
  (
    cd "$$dir" || exit 1
    set -m
    nohup "$$@" >> "$(LOG)/$$name.log" 2>&1 < /dev/null &
    echo $$! > "$(RUN)/$$name.pid"
  )
}

probe_kafka() { [ -n "$$(listeners 9092)" ]; }
probe_api() { curl -sf -o /dev/null --max-time 2 http://127.0.0.1:8000/healthz; }
probe_web() { [ -n "$$(listeners 4321)" ]; }
# The stream has no port to ask; surviving its first seconds is the signal available.
probe_stream() { [ $$((SECONDS - LAUNCHED_AT)) -ge 3 ]; }

await() {
  local name="$$1" pid="$$2" limit="$$3"
  while :; do
    if ! tree_alive "$$pid"; then
      rm -f "$(RUN)/$$name.pid"
      fail "$$name" "exited while starting" "$$name.log"
      return 1
    fi
    if "probe_$$name"; then return 0; fi
    if [ $$((SECONDS - LAUNCHED_AT)) -ge "$$limit" ]; then
      fail "$$name" "not ready after $${limit}s (pid $$pid is still running)" "$$name.log"
      return 1
    fi
    sleep 0.5
  done
}

# start_managed NAME PORT LIMIT DIR COMMAND...   (PORT may be empty)
start_managed() {
  local name="$$1" port="$$2" limit="$$3" dir="$$4" pid holder
  shift 4
  pid="$$(owned_pid "$$name")"
  if [ -n "$$pid" ]; then
    say "$$name" "already running (pid $$pid)"
    return 0
  fi
  if [ -n "$$port" ]; then
    holder="$$(listeners "$$port")"
    # The same service started by hand (pnpm dev, scout serve api) is not a conflict: use
    # it, say so, and leave it out of STARTED so an interrupted start does not stop it.
    if [ -n "$$holder" ] && ps -o command= -p "$${holder%% *}" 2>/dev/null \
      | grep -q -- "$$(marker_of "$$name")"; then
      say "$$name" "already running outside make on :$$port (pid $$holder) - using it; make restart replaces it"
      return 0
    fi
    if [ -n "$$holder" ]; then
      say "$$name" "FAILED: port $$port is held by pid $$holder ($$(name_of "$${holder%% *}")), which make did not start - run: make stop"
      return 1
    fi
  fi
  say "$$name" "starting"
  launch "$$name" "$$dir" "$$@" || { say "$$name" "FAILED: could not launch"; return 1; }
  pid="$$(cat "$(RUN)/$$name.pid")"
  STARTED="$$name $$STARTED"
  LAUNCHED_AT=$$SECONDS
  await "$$name" "$$pid" "$$limit" || return 1
  if [ -n "$$port" ]; then
    say "$$name" "up on :$$port (pid $$pid, $$((SECONDS - LAUNCHED_AT))s)"
  else
    say "$$name" "running (pid $$pid)"
  fi
}

start_kafka() {
  if [ ! -f "$(KAFKA_CONF)" ] || [ ! -f "$(KAFKA_DATA)/meta.properties" ]; then
    say kafka "no broker storage yet - initializing"
    init_kafka || { say kafka "FAILED: could not initialize $(KAFKA_DATA)"; return 1; }
  fi
  start_managed kafka 9092 45 "$(CURDIR)" \
    env KAFKA_HEAP_OPTS="$(KAFKA_HEAP)" "$(KAFKA_BIN)/kafka-server-start" "$(KAFKA_CONF)"
}
start_stream() { start_managed stream "" 30 "$(CURDIR)" uv run scout stream serve; }
# The API loads its models before it listens, so the first start takes the longest.
start_api() { start_managed api 8000 120 "$(CURDIR)" uv run scout serve api; }
# --ignore-lock keeps the dev server in the foreground of its own process group. Without it
# Astro detaches a second server whenever it thinks an agent launched it, the launcher exits,
# and the pid recorded here would name nothing. Make does the port check Astro's lock was for.
start_web() {
  start_managed web 4321 60 "$(CURDIR)/apps/web" ./node_modules/.bin/astro dev --ignore-lock
}

stop_named() {
  case "$$1" in
    web) stop_service web 4321 5 ;;
    api) stop_service api 8000 10 ;;
    stream) stop_service stream "" 15 ;;
    kafka) stop_service kafka 9092 20 ;;
    postgres) stop_postgres ;;
  esac
}

preflight() {
  local missing=""
  [ -x "$(PG_BIN)/pg_ctl" ] || missing="postgresql@$(PG_VER) (brew install postgresql@$(PG_VER) pgvector)"
  [ -x "$(KAFKA_BIN)/kafka-server-start" ] || missing="$${missing:+$$missing, }kafka (brew install kafka)"
  [ -d .venv ] || missing="$${missing:+$$missing, }the Python environment (make setup)"
  [ -x apps/web/node_modules/.bin/astro ] || missing="$${missing:+$$missing, }the web dependencies (make setup)"
  if [ -n "$$missing" ]; then
    say stack "FAILED: missing $$missing"
    return 1
  fi
  [ -f .env ] || { cp .env.example .env && say stack "created .env from .env.example"; }
  mkdir -p "$(LOG)" "$(RUN)"
}

stack_start() {
  local name t0=$$SECONDS
  STARTED=""
  trap 'echo; say stack "interrupted - stopping what this run started"; for name in $$STARTED; do stop_named "$$name"; done; say stack "rolled back"; exit 130' INT TERM
  preflight || return 1
  say stack "starting postgres, kafka, stream, api, web"
  if ! { start_postgres && start_kafka && start_stream && start_api && start_web; }; then
    trap - INT TERM
    say stack "start FAILED - whatever came up is still running (make status, make stop)"
    return 1
  fi
  trap - INT TERM
  say stack "ready ($$((SECONDS - t0))s)"
  echo
  echo "  web       http://localhost:4321   (no sign-in - you are the local user)"
  echo "  api docs  http://localhost:8000/docs"
  echo "  logs      make logs        status: make status        stop: make stop"
  echo
  echo "  next: make seed   (chat needs 'ollama serve' + qwen2.5:3b-instruct, or a cloud key in .env)"
}

stack_stop() {
  local name t0=$$SECONDS
  mkdir -p "$(RUN)"
  say stack "stopping web, api, stream, kafka, postgres"
  for name in web api stream kafka postgres; do stop_named "$$name"; done
  say stack "stopped ($$((SECONDS - t0))s)"
}

# Follow the logs in the foreground; Ctrl-C stops the whole stack. The tail is stopped by
# hand: a non-interactive shell starts background jobs with SIGINT ignored, so the Ctrl-C
# that reaches this shell never reaches it.
stack_follow() {
  say stack "following logs - Ctrl-C stops everything"
  tail -n 0 -F "$(LOG)"/*.log &
  FOLLOW_PID=$$!
  trap 'kill "$$FOLLOW_PID" 2>/dev/null; echo; say stack "interrupt received"; stack_stop; exit 0' INT TERM
  wait "$$FOLLOW_PID"
}

status_line() { printf '  %-9s %-8s %-6s %s\n' "$$1" "$$2" "$$3" "$$4"; }

status_service() {
  local name="$$1" port="$$2" pid holder
  pid="$$(owned_pid "$$name")"
  holder=""
  if [ -n "$$port" ]; then holder="$$(listeners "$$port")"; fi
  if [ -n "$$pid" ] && { [ -z "$$port" ] || [ -n "$$holder" ]; }; then
    status_line "$$name" up "$${port:+:$$port}" "pid $$pid, up $$(uptime_of "$$pid")"
  elif [ -n "$$pid" ]; then
    status_line "$$name" starting ":$$port" "pid $$pid, not listening yet"
  elif [ -n "$$holder" ] && ps -o command= -p "$${holder%% *}" 2>/dev/null \
    | grep -q -- "$$(marker_of "$$name")"; then
    status_line "$$name" up ":$$port" "pid $$holder, up $$(uptime_of "$${holder%% *}"), started outside make"
  elif [ -n "$$holder" ]; then
    status_line "$$name" stray ":$$port" "pid $$holder ($$(name_of "$${holder%% *}")) was not started by make - make stop clears it"
  else
    status_line "$$name" stopped "" ""
  fi
}

stack_status() {
  local pid
  if "$(PG_BIN)/pg_ctl" -D "$(PGDATA)" status >/dev/null 2>&1; then
    pid="$$(head -n 1 "$(PGDATA)/postmaster.pid" 2>/dev/null)"
    status_line postgres up :5432 "pid $$pid, up $$(uptime_of "$$pid")"
  elif [ -n "$$(listeners 5432)" ]; then
    status_line postgres foreign :5432 "pid $$(listeners 5432) is another Postgres, not this repo's"
  else
    status_line postgres stopped "" ""
  fi
  status_service kafka 9092
  status_service stream ""
  status_service api 8000
  status_service web 4321
}
endef
export STACK_LIB

help: ## list targets
	@grep -E '^[a-z0-9-]+:.*##' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  \033[1m%-18s\033[0m %s\n", $$1, $$2}'

# `uv sync --extra stream` rather than a plain sync: bytewax and the kafka client live in an
# optional extra, and `make start` runs the streaming pipeline, so a local checkout wants them.
# The deployed image builds without them and drives the same work from the scheduler instead.
setup: ## install toolchains, dependencies, and the local Postgres cluster
	@command -v brew >/dev/null || { echo "Homebrew is required: https://brew.sh"; exit 1; }
	@command -v uv   >/dev/null || { echo "uv is required: https://docs.astral.sh/uv/"; exit 1; }
	@command -v pnpm >/dev/null || { echo "pnpm is required: npm install -g pnpm"; exit 1; }
	@[ -x "$(PG_BIN)/initdb" ] || { echo "postgresql@$(PG_VER) is required: brew install postgresql@$(PG_VER) pgvector"; exit 1; }
	@[ -f "$$(brew --prefix)/share/postgresql@$(PG_VER)/extension/vector.control" ] || \
	  { echo "pgvector is required: brew install pgvector"; exit 1; }
	@command -v ollama >/dev/null || echo "note: no ollama — chat needs it (brew install ollama; ollama pull qwen2.5:3b-instruct) or a cloud key in .env"
	@[ -x "$(KAFKA_BIN)/kafka-storage" ] || { echo "kafka is required: brew install kafka"; exit 1; }
	uv sync --extra stream
	cd apps/web && pnpm install
	@mkdir -p $(LOG) $(RUN)
	@eval "$$STACK_LIB"; init_postgres && init_kafka
	@[ -f .env ] || { cp .env.example .env && echo "created .env from .env.example"; }
	@echo "setup complete — next: make start"

start: ## start the whole stack in the background: postgres, kafka, stream, api, web
	@eval "$$STACK_LIB"; stack_start

stop: ## stop the whole stack, newest first, and clear anything left on its ports
	@eval "$$STACK_LIB"; stack_stop

restart: ## stop, then start
	@eval "$$STACK_LIB"; stack_stop && stack_start

up: ## start the stack and follow its logs; Ctrl-C stops everything
	@eval "$$STACK_LIB"; stack_start && stack_follow

status: ## show what is running, on which port, under which pid
	@eval "$$STACK_LIB"; stack_status

logs: ## tail the local service logs
	tail -f $(LOG)/*.log

seed: ## ingest ~25 recent cs.LG papers and index them
	uv run scout ingest --since $$(uv run python -c "from datetime import UTC, datetime, timedelta; print((datetime.now(UTC)-timedelta(days=7)).date())") --category cs.LG --max 25
	uv run scout index

digest: ## build and publish this week's digest (needs the LLM up)
	uv run scout digest

eval: ## score retrieval against the labeled query set (the manual gate for retrieval changes)
	uv run scout eval retrieval -k 10

scheduler: ## run the refresh loop in the foreground (Ctrl-C to stop)
	uv run scout serve scheduler

kafka-start: ## start the kafka broker (KRaft single node) in the background
	@eval "$$STACK_LIB"; mkdir -p $(LOG) $(RUN); STARTED=""; start_kafka

kafka-stop: ## stop the kafka broker
	@eval "$$STACK_LIB"; mkdir -p $(RUN); stop_named kafka

# The backend deploys itself: Railway builds docker/api.Dockerfile on every push to main
# (railway.json is the config), so there is nothing to build or start from here - these two
# targets are the client side: prove the deployment, and hold a copy of the data.
deploy-verify: ## check the deployed backend is current, migrated, and fetching
	./deploy/verify.sh

backup: ## dump the deployed database, keep a week, verify the file
	./deploy/backup.sh

release: ## tag main as its version and publish the GitHub release (DRY_RUN=1 rehearses)
	DRY_RUN=$(DRY_RUN) ./deploy/release.sh

check: ## everything CI runs: lint, types, unit tests, web check + build
	uv run ruff check researchscout tests
	uv run ruff format --check researchscout tests
	uv run mypy researchscout
	uv run pytest -m "not integration"
	cd apps/web && pnpm astro check && pnpm build

clean: ## stop everything and delete .local (all Postgres data, logs, pids)
	@$(MAKE) stop
	rm -rf $(LOCAL)
	@echo "removed $(LOCAL)"
