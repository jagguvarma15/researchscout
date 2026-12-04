"""One version number, wherever it is written down."""

import json
import re
import tomllib
from pathlib import Path

import researchscout

ROOT = Path(__file__).resolve().parent.parent


def _declared() -> str:
    with (ROOT / "pyproject.toml").open("rb") as handle:
        version = tomllib.load(handle)["project"]["version"]
    assert isinstance(version, str)
    return version


def test_the_package_reports_the_version_it_is_published_as() -> None:
    # The API serves __version__ in its status payload and its user agent; pyproject is
    # what the build reads. They are two spellings of one fact.
    assert researchscout.__version__ == _declared()


def test_the_web_package_carries_the_same_version() -> None:
    web = json.loads((ROOT / "apps" / "web" / "package.json").read_text())
    assert web["version"] == _declared()


def test_the_version_is_plain_semver() -> None:
    # The site compares the API's version against the one it needs, number by number; a
    # suffix would read as "unknown" there and silence the warning.
    assert re.fullmatch(r"\d+\.\d+\.\d+", _declared())


def test_the_site_never_needs_an_api_newer_than_this_one() -> None:
    releases = (ROOT / "apps" / "web" / "src" / "data" / "releases.ts").read_text()
    match = re.search(r"^export const MIN_API_VERSION = '(\d+\.\d+\.\d+)';$", releases, re.M)
    assert match, "MIN_API_VERSION moved or changed shape; deploy/verify.sh reads this line too"
    needed = tuple(int(part) for part in match.group(1).split("."))
    assert needed <= tuple(int(part) for part in _declared().split("."))
