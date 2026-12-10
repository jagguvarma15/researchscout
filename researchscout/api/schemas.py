"""Request/response bodies for the HTTP API."""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Any, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, field_validator

from researchscout.answer import FastEntry
from researchscout.retrieve.search import ScoredPaper
from researchscout.schema import Author, Paper, PaperLabel


class PaperSummary(BaseModel):
    """A paper as returned by the list/detail endpoints (never the full text)."""

    id: str
    title: str
    abstract: str
    authors: list[Author]
    categories: list[str]
    primary_category: str | None
    venue: str | None
    comment: str | None
    citation_count: int = 0
    published_at: datetime
    # The newest revision seen (arXiv's vN); None where it was never recorded.
    version: int | None = None
    # When the paper was last revised, or None for one still at its first version. Known
    # for every row, including those without a recorded version number.
    revised_at: datetime | None = None
    # When this corpus first stored the paper: what "new since your last visit" compares.
    arrived_at: datetime | None = None
    source: str
    url: str | None
    pdf_url: str | None
    # Stream enrichment (None until the categorize stage has seen the paper). Sections
    # stay internal: they only feed LLM answer context and no UI needs them.
    keywords: list[str] | None = None
    labels: list[PaperLabel] | None = None
    score: float | None = None
    # Why the personalized feed picked this paper (None everywhere else).
    reason: str | None = None

    @classmethod
    def from_paper(
        cls, paper: Paper, *, score: float | None = None, reason: str | None = None
    ) -> Self:
        revised = paper.updated_at is not None and paper.updated_at > paper.published_at
        return cls(
            id=paper.id,
            title=paper.title,
            abstract=paper.abstract,
            authors=paper.authors,
            categories=paper.categories,
            primary_category=paper.primary_category,
            venue=paper.venue,
            comment=paper.comment,
            citation_count=paper.citation_count,
            published_at=paper.published_at,
            version=paper.version,
            revised_at=paper.updated_at if revised else None,
            arrived_at=paper.arrived_at,
            source=paper.source,
            url=paper.url,
            pdf_url=paper.pdf_url,
            keywords=paper.keywords,
            labels=paper.labels,
            score=score,
            reason=reason,
        )


class PaperVersionInfo(BaseModel):
    """One recorded revision of a paper."""

    version: int
    # When the source says this version was submitted.
    submitted_at: datetime | None = None
    observed_at: datetime
    # Against the version held before it; None when there was nothing to compare with.
    title_changed: bool | None = None
    abstract_changed: bool | None = None
    comment: str | None = None
    # This version at the source, when the source keeps old versions addressable.
    url: str | None = None


class PaperVersions(BaseModel):
    """A paper's revision history, newest first.

    Only versions that were fetched are listed, plus the first. ``current`` can therefore be
    higher than the count of items: the versions between were never seen here.
    """

    current: int | None = None
    items: list[PaperVersionInfo] = []


class PaperList(BaseModel):
    items: list[PaperSummary]
    # total is the unpaginated facet count; None under q, where search returns at most k.
    total: int | None = None
    limit: int = 20
    offset: int = 0


class FeedProfileInfo(BaseModel):
    """The shape of a reader's For You profile, for the page's transparency header."""

    interests: int
    saves: int
    reads: int
    centroids: int


class FeedResponse(PaperList):
    # None on cold start (no profile) and from a pre-wave backend; both web builds tolerate both.
    profile: FeedProfileInfo | None = None
    # The look-back actually used after clamping to retention, and the retention window
    # itself (None = off), so the page can offer only windows the corpus can fill.
    window_days: int | None = None
    retention_days: int | None = None


class SavedIdList(BaseModel):
    """Just the saved paper ids - what the feed pages need to light their save buttons."""

    ids: list[str]


class SeenIdList(BaseModel):
    """The papers a reader opened lately - what lets a list show where they have been."""

    ids: list[str]


class SavedPaperState(BaseModel):
    """One paper's place in the caller's reading list.

    Always an answer, never a 404: ``saved`` false with the defaults says the paper is not
    in the list, so a client can tell that apart from an API too old to have the route.
    ``vocabulary`` is every tag the reader uses, for the editor's suggestions.
    """

    saved: bool
    status: str = "to-read"
    tags: list[str] = []
    note: str | None = None
    saved_at: datetime | None = None
    vocabulary: list[str] = []


class SavedUpdate(BaseModel):
    """A PATCH over one saved row - absent fields change nothing, empty values clear."""

    status: Literal["to-read", "reading", "done"] | None = None
    tags: list[Annotated[str, Field(min_length=1, max_length=40)]] | None = Field(
        default=None, max_length=20
    )
    note: Annotated[str, Field(max_length=4000)] | None = None


class SavedPaperItem(PaperSummary):
    """A reading-list row: the paper plus its library fields."""

    status: str = "to-read"
    tags: list[str] = []
    note: str | None = None
    saved_at: datetime | None = None


class SavedList(BaseModel):
    items: list[SavedPaperItem]
    # Every tag the reader uses, for the chips over the library.
    tags: list[str] = []
    # Papers per reading status under the same tag and search, for the tabs.
    counts: dict[str, int] = {}


class HighlightRectBody(BaseModel):
    x: float
    y: float
    w: float
    h: float


class HighlightBody(BaseModel):
    """One reader mark, mirrored from the browser's local copy."""

    id: str = Field(min_length=1, max_length=64)
    page: int = Field(ge=1, le=10_000)
    color: str = Field(max_length=32)
    text: str = Field(max_length=2000)
    note: Annotated[str, Field(max_length=2000)] | None = None
    rects: list[HighlightRectBody] = Field(max_length=50)


class HighlightsPayload(BaseModel):
    items: list[HighlightBody] = Field(max_length=200)


class PushKeys(BaseModel):
    """The browser's encryption keys, exactly as PushSubscription.toJSON hands them over."""

    p256dh: str = Field(min_length=1, max_length=200)
    auth: str = Field(min_length=1, max_length=100)


class PushSubscriptionBody(BaseModel):
    endpoint: str = Field(min_length=1, max_length=1000, pattern=r"^https://")
    keys: PushKeys


class PushUnsubscribeBody(BaseModel):
    endpoint: str = Field(min_length=1, max_length=1000)


class RelatedPapers(BaseModel):
    """A paper's neighborhood, from the citation graph and the embedding space.

    References and cited_by cover only works stored in this corpus — the graph holds arXiv
    ids for everything a paper cites, but a related-papers list can only link to pages that
    exist here. Every entry carries its breakthrough momentum in ``score`` (similar entries
    are ordered by embedding distance) so the page's signal meters share one scale.
    """

    references: list[PaperSummary]
    cited_by: list[PaperSummary]
    similar: list[PaperSummary]


class ChatTurn(BaseModel):
    """One prior exchange turn, sent back by the client for conversation context."""

    role: Literal["user", "assistant"]
    text: str = Field(min_length=1, max_length=2000)


class AskRequest(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    k: int = Field(default=8, ge=1, le=50)
    days: int | None = Field(default=None, ge=1, le=365)
    agentic: bool = False
    # "fast" answers extractively with no LLM call and skips the chat guardrail. The
    # schema default stays "llm" so existing clients and the CLI are byte-identical; the
    # chat drawer opts into fast explicitly.
    mode: Literal["fast", "llm"] = "llm"
    # The conversation so far, newest last. LLM answers weave it into the one model call
    # (never a separate rewrite request - the daily quota is small) and use the previous
    # user turn to sharpen retrieval for short follow-ups; fast answers stay single-shot
    # by design, so they accept and ignore it.
    history: list[ChatTurn] = Field(default_factory=list, max_length=8)
    # Scope retrieval to one stored paper ("ask about this paper"). The freshness window
    # is lifted for the pinned paper - its age is irrelevant when it was chosen by hand.
    paper_id: str | None = Field(default=None, max_length=200)


class UsedPaper(BaseModel):
    id: str
    title: str
    score: float

    @classmethod
    def from_scored(cls, item: ScoredPaper) -> UsedPaper:
        return cls(id=item.paper.id, title=item.paper.title, score=item.score)


class AskResponse(BaseModel):
    text: str
    cited: list[str]
    hallucinated: list[str]
    used: list[UsedPaper]
    # False only for fast-mode answers under the relevance floor (nothing matched).
    found: bool = True
    # The agentic sub-questions, when a deep ask decomposed into more than one.
    plan: list[str] | None = None


class FastResultItem(BaseModel):
    """One structured fast-answer hit, streamed to the drawer in the ``results`` event."""

    id: str
    title: str
    published_at: datetime
    venue: str | None
    matches: list[str]
    keywords: list[str]
    excerpt: str | None
    relevance: float | None

    @classmethod
    def from_entry(cls, entry: FastEntry) -> FastResultItem:
        return cls(
            id=entry.id,
            title=entry.title,
            published_at=entry.published_at,
            venue=entry.venue,
            matches=entry.matches,
            keywords=entry.keywords,
            excerpt=entry.excerpt,
            relevance=entry.relevance,
        )


class WebSearchHit(BaseModel):
    provider: Literal["arxiv", "s2"]
    title: str
    authors: list[str]
    year: int | None = None
    snippet: str
    arxiv_id: str | None = None
    url: str | None = None
    already_known: bool = False
    paper_id: str | None = None


class WebSearchResponse(BaseModel):
    query: str
    hits: list[WebSearchHit]
    providers_failed: list[str]


class ImportRequest(BaseModel):
    arxiv_id: str = Field(min_length=1, max_length=64)


class ImportResponse(BaseModel):
    id: str
    title: str
    already_known: bool
    enrichment_queued: bool
    #: True when the paper's embedding was written synchronously with the import.
    embedded: bool = False


class KeywordCount(BaseModel):
    keyword: str
    papers: int


class KeywordList(BaseModel):
    # items are ranked papers desc then keyword asc; total counts distinct keywords
    # before the limit cut.
    items: list[KeywordCount]
    total: int


class MeResponse(BaseModel):
    """The signed-in account, and whether it still owes a terms acceptance."""

    sub: str
    username: str
    email: str | None = None
    display_name: str | None = None
    avatar: str | None = None
    # The stored appearance and layout envelope, exactly as the web app last sent it.
    prefs: dict[str, Any] | None = None
    terms_required: str
    terms_accepted_version: str | None = None
    terms_accepted: bool


class PrefsEnvelope(BaseModel):
    """The web app's appearance and layout choices, as it stores them in the browser.

    Every choice is an enumerated value and an absent one means the default, so the whole
    thing is checked here rather than trusted: this is rendered back into page markup for
    the next device. ``at`` is the client's clock in milliseconds when the choice was made;
    the newest envelope wins on both sides.
    """

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    v: Literal[2]
    # Capped at the year 2100 so a broken clock cannot pin an envelope as newest forever.
    at: int = Field(ge=0, le=4_102_444_800_000)
    accent: Literal["forest", "ocean", "plum"] | None = None
    font_size: Literal["small", "large"] | None = Field(default=None, alias="fontSize")
    density: Literal["compact"] | None = None
    motion: Literal["reduced"] | None = None
    view: Literal["cards", "table"] | None = None
    width: Literal["focused"] | None = None
    rail: Literal["collapsed"] | None = None
    # The preview pane shows unless it was turned off, so "off" is the one value kept.
    # "on" is what a page loaded before that change still sends; it means the default.
    split: Literal["on", "off"] | None = None
    # Opened papers recede in a list unless the reader turned that off.
    opened: Literal["off"] | None = None

    @field_validator("split")
    @classmethod
    def _the_pane_is_the_default(cls, value: str | None) -> str | None:
        return None if value == "on" else value

    def stored(self) -> dict[str, Any]:
        """The JSON to keep: the web app's own key names, defaults left out."""
        return self.model_dump(by_alias=True, exclude_none=True)


class MeUpdate(BaseModel):
    """A partial update: only the fields present are applied.

    The avatar is a slug naming one of the web app's drawn set; the server checks the shape
    only, because the set lives in the web app and unknown values fall back to initials
    there. An empty string clears it. ``prefs`` replaces the stored envelope when it is
    newer than the one held, and an explicit null clears it.
    """

    display_name: str | None = Field(default=None, min_length=1, max_length=80)
    avatar: str | None = Field(default=None, pattern=r"^[a-z0-9-]{0,32}$")
    prefs: PrefsEnvelope | None = None


class ViewLayout(BaseModel):
    """How a saved view arranges its list: the two choices that are about the list itself.

    Width and the side rail are about the window and stay with the device; a view that
    collapsed the rail when applied would be changing something nobody asked it to.
    """

    model_config = ConfigDict(extra="forbid")

    view: Literal["cards", "table"] | None = None
    # As in the preferences: "off" hides the preview pane, "on" is the default spelled out.
    split: Literal["on", "off"] | None = None

    @field_validator("split")
    @classmethod
    def _the_pane_is_the_default(cls, value: str | None) -> str | None:
        return None if value == "on" else value

    def stored(self) -> dict[str, Any] | None:
        """The JSON to keep, or None for the plain list."""
        return self.model_dump(exclude_none=True) or None


class SavedViewInfo(BaseModel):
    id: int
    name: str
    # Already reduced to the feed's own parameters; safe to place after "/?".
    query_string: str
    layout: ViewLayout | None = None
    position: int
    revision: int
    updated_at: datetime


class SavedViewList(BaseModel):
    items: list[SavedViewInfo]
    # How many an account may keep, so the menu can say so without hard-coding it.
    limit: int


class SavedViewCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    query_string: str = Field(default="", max_length=2000)
    layout: ViewLayout | None = None


class SavedViewUpdate(BaseModel):
    """A partial update made against ``revision``; only the fields present are applied.

    ``layout: null`` is a change (back to the plain list), which is why presence and not
    the value decides what is applied.
    """

    revision: int = Field(ge=1)
    name: str | None = Field(default=None, min_length=1, max_length=120)
    query_string: str | None = Field(default=None, max_length=2000)
    layout: ViewLayout | None = None
    position: int | None = Field(default=None, ge=1)


class TermsAcceptance(BaseModel):
    version: str


class AccountDeleted(BaseModel):
    deleted: bool


class MeSummary(BaseModel):
    """The account in numbers, for its own profile page.

    ``saved`` holds every reading status, zero included. ``opened`` counts different papers
    opened in the last ``opened_days`` days - as far back as reading events are kept. The
    two highlight counts are null when highlights are not synced: they live in the reader's
    browser then, and the page counts them there.
    """

    member_since: datetime | None = None
    saved: dict[str, int]
    interests: int
    opened: int
    opened_days: int
    dismissed: int
    highlights: int | None = None
    highlighted_papers: int | None = None


# --- Per-account site state (a cache; see researchscout/store/account.py) ---


class SearchRecord(BaseModel):
    query: str = Field(min_length=1, max_length=200)


class SearchHistory(BaseModel):
    items: list[str]


class ViewRecord(BaseModel):
    paper_id: str = Field(min_length=1, max_length=200)


class RecentPaperList(BaseModel):
    """Papers this account opened, newest first - hydrated, because a bare id shows nothing."""

    items: list[PaperSummary]
    # When each was last opened, by paper id. Beside the items rather than on them, so a
    # paper keeps one shape wherever it is listed.
    viewed_at: dict[str, datetime] = {}


class DismissRequest(BaseModel):
    paper_id: str = Field(min_length=1, max_length=200)


class DismissalList(BaseModel):
    items: list[str]


class FilterState(BaseModel):
    """The feed's query string verbatim, which is already the whole filter state."""

    query_string: str | None = Field(default=None, max_length=2000)


# --- The AI landscape (see researchscout/catalog.py) ---


class BenchmarkResultSummary(BaseModel):
    """One model's score on one benchmark. ``model_id`` is null when it is not in the catalogue."""

    benchmark: str
    model: str
    model_id: str | None = None
    score: float
    measured_on: date | None = None
    origin: str | None = None
    #: The benchmark's scale, carried alongside the score because it belongs to the benchmark:
    #: without it a page has a number and no way to know whether it is a percentage.
    scale: str = "fraction"


class ModelSummary(BaseModel):
    """One model in the landscape, merged from every source that describes it."""

    id: str
    name: str
    organization: str | None
    publication_date: date | None
    domains: list[str]
    task: str | None
    parameters: float | None
    training_compute_flop: float | None
    accessibility: str | None
    open_weights: bool | None
    link: str | None
    #: The paper this model came from, when this corpus holds it. The join the pages turn on.
    paper_id: str | None
    hf_repo: str | None
    hf_downloads: int | None
    hf_likes: int | None
    sources: list[str]
    scores: list[BenchmarkResultSummary] = Field(default_factory=list)

    @classmethod
    def from_row(cls, row: Any) -> ModelSummary:
        return cls(
            id=row.id,
            name=row.name,
            organization=row.organization,
            publication_date=row.publication_date,
            domains=[part for part in (row.domains or "").split(",") if part],
            task=row.task,
            parameters=row.parameters,
            training_compute_flop=row.training_compute_flop,
            accessibility=row.accessibility,
            open_weights=row.open_weights,
            link=row.link,
            paper_id=row.paper_id,
            hf_repo=row.hf_repo,
            hf_downloads=row.hf_downloads,
            hf_likes=row.hf_likes,
            sources=[part for part in (row.sources or "").split(",") if part],
        )


class ModelList(BaseModel):
    items: list[ModelSummary]
    total: int = 0
    limit: int = 50
    offset: int = 0


class BenchmarkSummary(BaseModel):
    id: str
    name: str
    released_on: date | None
    result_count: int
    #: "fraction" when the scores read as percentages, "raw" when they are a ratio, an Elo or
    #: an amount of money. Eleven of the hub's benchmarks are the latter.
    score_scale: str = "fraction"

    @classmethod
    def from_row(cls, row: Any) -> BenchmarkSummary:
        return cls(
            id=row.id,
            name=row.name,
            released_on=row.released_on,
            result_count=row.result_count,
            score_scale=getattr(row, "score_scale", "fraction"),
        )


class BenchmarkList(BaseModel):
    items: list[BenchmarkSummary]


class BenchmarkDetail(BenchmarkSummary):
    results: list[BenchmarkResultSummary] = Field(default_factory=list)


class BenchmarkColumn(BaseModel):
    """One column of the provider comparison: the benchmark id, how to head it, and its scale.

    ``scale`` is "fraction" when the numbers read as percentages and "raw" when they do not -
    a ratio, an Elo, an amount of money. Sent because only the server knows it, and a page that
    guesses from the handful of values it can see would format the same benchmark two ways.
    """

    id: str
    name: str
    scale: str = "fraction"


class ProviderSummary(BaseModel):
    """One provider's current flagship model and what it scores.

    ``scores`` is keyed by benchmark id rather than being a list, because the table draws a
    fixed set of columns and a missing score is a blank cell rather than a shorter row.
    """

    provider: str
    country: str | None = None
    model_id: str
    model_name: str
    published_on: date | None = None
    paper_id: str | None = None
    open_weights: bool | None = None
    scores: dict[str, float] = Field(default_factory=dict)


class ProviderList(BaseModel):
    """The provider comparison, and the benchmark columns that actually have data."""

    columns: list[BenchmarkColumn] = Field(default_factory=list)
    items: list[ProviderSummary] = Field(default_factory=list)


class SourceInfo(BaseModel):
    """One registered source as the /about page shows it.

    Flat by design: the attribution fields are null together when a source has not declared
    them, and the page renders that gap rather than hiding the source.
    """

    name: str
    kind: str
    enabled: bool
    display_name: str | None = None
    homepage: str | None = None
    terms_url: str | None = None
    data_license: str | None = None
    provides: str | None = None


class SourceList(BaseModel):
    items: list[SourceInfo]


class DigestItem(BaseModel):
    paper_id: str
    title: str
    score: float
    citations: float
    # Enrichment stored since the items payload widened; defaults cover legacy rows.
    primary_category: str | None = None
    keywords: list[str] = []
    authors: list[str] = []
    author_count: int = 0
    venue: str | None = None
    # Per-signal-type breakthrough contributions - why the paper ranked.
    why: dict[str, float] = {}


class DigestSummary(BaseModel):
    slug: str
    # weekly | daily; defaulted for rows serialized before the column existed.
    kind: str = "weekly"
    title: str
    period_start: datetime
    period_end: datetime
    # How many papers the issue carries, for the index page; 0 on rows stored
    # before the field existed.
    item_count: int = 0
    # False when the weekly prose is the deterministic fallback.
    llm_ok: bool = True


class DigestDetail(DigestSummary):
    body: str
    items: list[DigestItem]


class DigestList(BaseModel):
    items: list[DigestSummary]
    total: int = 0
    limit: int = 20
    offset: int = 0


class TopicPaper(BaseModel):
    paper_id: str
    title: str
    score: float
    # Filled on the topic-detail read (joined from the paper) so a member can show its field
    # and date; left null on the index list and for members no longer in the corpus.
    primary_category: str | None = None
    published_at: datetime | None = None


class TopicHistoryPoint(BaseModel):
    built_at: datetime
    size: int


class TopicSummary(BaseModel):
    id: int
    label: str
    summary: str | None
    score: float
    size: int
    # new | rising | steady | fading (None before the first continuity-aware build).
    trend: str | None = None
    # Cluster size per build, oldest first - the sparkline behind the trend word.
    history: list[TopicHistoryPoint] = []


class TopicDetail(TopicSummary):
    papers: list[TopicPaper]


class TopicList(BaseModel):
    items: list[TopicDetail]


class EventIn(BaseModel):
    event: Literal["impression", "click", "dwell", "dismiss", "open_pdf"]
    paper_id: str = Field(min_length=1, max_length=200)
    rank: int | None = Field(default=None, ge=0, le=10000)
    value: float | None = Field(default=None, ge=0)
    surface: str | None = Field(default=None, max_length=40)


class EventBatch(BaseModel):
    events: list[EventIn] = Field(min_length=1, max_length=200)


class EventAck(BaseModel):
    stored: int


class InterestList(BaseModel):
    interests: list[str]


class InterestUpdate(BaseModel):
    interests: list[Annotated[str, Field(min_length=1, max_length=40)]] = Field(max_length=20)


class StreamStatBucket(BaseModel):
    bucket: datetime
    stage: str
    kind: str
    source: str
    outcome: str
    category: str | None
    packets: int
    avg_seconds: float | None


class StreamStats(BaseModel):
    hours: int
    buckets: list[StreamStatBucket]


class SchedulerRun(BaseModel):
    """One scheduled task run from the ledger; still running while finished_at is null."""

    task: str
    started_at: datetime
    finished_at: datetime | None
    ok: bool
    note: str


class HealthCheckInfo(BaseModel):
    """One self-check verdict: ok, warn, fail, or skipped, with the reason."""

    name: str
    status: str
    detail: str


class ScheduleGroup(BaseModel):
    """One task group's wall-clock schedule and its next occurrence."""

    group: str
    at: list[str]
    timezone: str
    next_run: datetime | None


class AskStats(BaseModel):
    """Ask/chat metrics over a recent window: how often Scout answers, and how fast."""

    days: int
    asked: int
    found_rate: float | None
    fast_p50_ms: int | None
    fast_p95_ms: int | None
    llm_p50_ms: int | None
    llm_p95_ms: int | None
    # Recent questions that found nothing - the corpus-gap list.
    notfound: list[str] = []
    # Outcome counts over the window (defaults keep old readers whole).
    refused: int = 0
    llm_errors: int = 0
    busy: int = 0
    # Share of completed llm answers whose post-check dropped an invented citation.
    hallucination_rate: float | None = None


class FeedStats(BaseModel):
    """For You render latency over a recent window, for the status payload and about page."""

    days: int
    requests: int
    p50_ms: int | None
    p95_ms: int | None
    cache_hit_rate: float | None


# Ten minutes is far past any real load; a larger number is a broken clock, not a slow page.
_Ms = Annotated[int, Field(ge=0, le=600_000)]


class PageTimingIn(BaseModel):
    """One page view as the browser timed it. A template for the route, never a real path."""

    # Lowercase words, slashes and :placeholders only: an id or a search cannot fit the shape.
    route: str = Field(pattern=r"^/[a-z:/-]{0,47}$")
    nav: Literal["hard", "soft", "restore"]
    device: Literal["phone", "desktop"]
    web: str | None = Field(default=None, pattern=r"^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$")
    ttfb_ms: _Ms | None = None
    fcp_ms: _Ms | None = None
    lcp_ms: _Ms | None = None
    ready_ms: _Ms | None = None
    server_ms: _Ms | None = None
    api_ms: _Ms | None = None
    api_rounds: int | None = Field(default=None, ge=0, le=100)


class PageTimingBatch(BaseModel):
    pages: list[PageTimingIn] = Field(min_length=1, max_length=20)


class PageTimingAck(BaseModel):
    stored: int


class PageRouteStats(BaseModel):
    """One route and navigation kind: how many views, and how long they took."""

    route: str
    nav: str
    views: int
    ttfb_p50_ms: int | None
    lcp_p50_ms: int | None
    lcp_p95_ms: int | None
    ready_p50_ms: int | None
    ready_p95_ms: int | None
    server_p50_ms: int | None
    api_p50_ms: int | None


class PageStats(BaseModel):
    """Page load timings from readers' browsers over a recent window."""

    days: int
    views: int
    routes: list[PageRouteStats]


class LlmPurposeCalls(BaseModel):
    """One purpose's share of today's model spend."""

    purpose: str
    calls: int
    ok: int
    quota: int
    errors: int
    prompt_tokens: int
    completion_tokens: int


class LlmStats(BaseModel):
    """Today's model usage from the llm_usage ledger - the daily-budget view."""

    model: str
    calls_today: int
    prompt_tokens_today: int
    completion_tokens_today: int
    by_purpose: list[LlmPurposeCalls] = []
    # The last time a call died on quota (7-day lookback), or None.
    last_quota_at: datetime | None = None


class CatalogFreshnessInfo(BaseModel):
    """When each dataset the trends family reads was last rebuilt - the "data as of" line."""

    models_at: datetime | None = None
    benchmarks_at: datetime | None = None
    topics_at: datetime | None = None
    # The newer of the model and benchmark refreshes - the single "catalogue data as of" moment.
    as_of: datetime | None = None


class SystemStatus(BaseModel):
    """What is deployed and whether it is fetching - the deploy-verify payload."""

    version: str
    build_sha: str | None
    migration: str | None
    papers: int
    # Freshness has two truths: published_at is the paper's submission time (what the feed
    # shows) and created_at is when it landed here (what "is the pipeline running" means).
    newest_paper_at: datetime | None
    newest_paper_created_at: datetime | None = None
    # The rolling corpus window in days (None = every paper is kept).
    retention_days: int | None = None
    runs: list[SchedulerRun]
    # The pipeline slot most recently due (None on an interval schedule) and the newest
    # scheduler start-up. Together they let a verifier tell "the ledger is young" apart from
    # "a slot passed with the scheduler up and nothing ran".
    pipeline_due_at: datetime | None = None
    scheduler_started_at: datetime | None = None
    # Database-only self-checks, plus the last scheduler health run's ledger row.
    health: list[HealthCheckInfo] = []
    last_health_run: SchedulerRun | None = None
    schedule: list[ScheduleGroup] = []
    # Ask/chat usage over the last week (None when nothing was asked).
    ask: AskStats | None = None
    # Today's model spend (None when no calls today and no recent quota death).
    llm: LlmStats | None = None
    # For You render latency over the last week (None when nothing was rendered).
    feed: FeedStats | None = None
    # Page load timings from readers' browsers over the last week (None when none arrived).
    pages: PageStats | None = None
    # When the model/benchmark catalogue and the topics were last rebuilt (None when empty).
    catalog: CatalogFreshnessInfo | None = None


class NotableModelInfo(BaseModel):
    """One row of the recent-models strip on /models."""

    id: str
    name: str
    provider: str
    country: str | None
    published_on: date | None
    parameters: float | None
    open_weights: bool | None


class NotableModelList(BaseModel):
    items: list[NotableModelInfo]


class SotaPointInfo(BaseModel):
    """One frontier advance on a benchmark: when a score became the best recorded."""

    on: date
    score: float
    model_name: str
    # The catalogue id of the model that set it, when it is in the catalogue - null otherwise,
    # so the frontier chart links each advance to its model page when it can.
    model_id: str | None = None


class SotaSeriesInfo(BaseModel):
    id: str
    name: str
    scale: str
    points: list[SotaPointInfo]


class TrendsResponse(BaseModel):
    """The /trends payload: benchmark frontiers over time plus recent notable releases."""

    sota: list[SotaSeriesInfo]
    releases: list[NotableModelInfo]


class HeadlineBenchmarkInfo(BaseModel):
    """One curated benchmark with the best curated-lab score and its holder."""

    id: str
    name: str
    scale: str
    result_count: int
    best_score: float
    model_id: str
    model_name: str
    provider: str


class HeadlineBenchmarkList(BaseModel):
    items: list[HeadlineBenchmarkInfo]
