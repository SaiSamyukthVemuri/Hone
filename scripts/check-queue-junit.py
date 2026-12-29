"""Verify the merge group's own Vitest and Playwright JUnit reports."""

import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path


class JUnitTree(ET.TreeBuilder):
    def doctype(self, name, pubid, system):
        raise ValueError("JUnit must not contain a DTD")


def require(ok, message):
    if not ok:
        raise ValueError(message)


PLAYWRIGHT = re.compile(r"playwright-[0-9]+\.xml")


def reports(directory, shards):
    lanes = {
        "vitest-unit": {"vitest-unit.xml": 1},
        "vitest-db": {"vitest-db.xml": 1},
        "playwright-storage-photos": {"vitest-db.xml": 1, PLAYWRIGHT: 1},
        "playwright-webkit": {PLAYWRIGHT: 2},
        "playwright-payment": {PLAYWRIGHT: 1},
        "playwright-mobile": {PLAYWRIGHT: 1},
        "playwright-google": {PLAYWRIGHT: 1},
    }
    for i in range(1, shards + 1):
        lanes[f"playwright-shard-{i}"] = {
            PLAYWRIGHT: 2 if i == 1 else 1,  # shard 1 also runs @exclusive
            f"playwright-native-3g-shard-{i}.xml": 1,
        }
    require({p.name for p in directory.iterdir()} == {"junit-" + lane for lane in lanes},
            "Missing or unexpected JUnit artifact")
    for lane, expected in lanes.items():
        files = list((directory / ("junit-" + lane)).iterdir())
        counts = Counter(PLAYWRIGHT if PLAYWRIGHT.fullmatch(p.name)
                         else p.name for p in files)
        require(counts == expected, f"Missing or unexpected report in {lane}")
        for path in files:
            yield lane, path


def check_counts(node, cases, skipped):
    require(cases > 0 and node.get("tests") == str(cases), "Empty or incomplete report")
    require(node.get("failures") == node.get("errors") == "0", "Reported failures or errors")
    if node.tag == "testsuite" or "skipped" in node.attrib:
        require(node.get("skipped") == str(skipped), "Inconsistent skipped count")


def verify(directory, shards):
    tree = subprocess.check_output(["git", "ls-tree", "-r", "--name-only", "-z", "HEAD"])
    expected = {f for f in tree.decode().split("\0") if re.search(r"\.(test|spec)\.[mc]?[jt]sx?$", f)}
    require(expected and shards > 0, "Empty test inventory or shard plan")
    passed, skipped = Counter(), Counter()
    webkit = set()
    for lane, path in reports(directory, shards):
        print(f"Checking {lane}/{path.name}")
        root = ET.parse(path, parser=ET.XMLParser(target=JUnitTree())).getroot()
        require(root.tag == "testsuites", "Expected JUnit testsuites")
        require(root.find(".//failure") is None and root.find(".//error") is None,
                "Failed test case")
        base = {"playwright-google": "e2e-google", "playwright-mobile": "e2e-mobile",
                "playwright-payment": "e2e-payment"}.get(lane, "e2e")
        if lane == "playwright-webkit":
            hosts = {suite.get("hostname") for suite in root}
            if hosts == {"webkit-cln-006-payment"}:
                base = "e2e-payment"
            else:
                require(hosts <= {"webkit-hon-62", "webkit-cln-006"}, "Unexpected WebKit project")
            webkit.add(base)
        total = omitted = 0
        for suite in root:
            require(suite.tag == "testsuite", "Unexpected JUnit element")
            name = suite.get("name")
            file = name if path.name.startswith("vitest-") else f"{base}/{name}"
            if path.name.startswith("playwright-native-"):
                require(file == "e2e/machine-create-mode-journey.spec.ts", "Unexpected native 3G file")
            require(file in expected, "Unexpected test file")
            count = 0
            for case in suite:
                require(case.tag == "testcase" and case.get("classname") == name and case.get("name"),
                        "Invalid test case")
                require(not ("status" in case.attrib or "result" in case.attrib) and
                        all(child.tag in {"properties", "system-out", "system-err", "skipped"}
                            for child in case), "Unexpected test outcome")
                count += case.find("skipped") is not None
            check_counts(suite, len(suite), count)
            total += len(suite)
            omitted += count
            passed[file] += len(suite) - count
            skipped[file] += count
        require(len(root.findall(".//skipped")) == omitted, "Unexpected skipped case")
        check_counts(root, total, omitted)
    require(webkit == {"e2e", "e2e-payment"}, "Missing WebKit coverage")
    gaps = {f for f in expected if not passed[f] or skipped[f]}
    for file in sorted(gaps):
        print(f"Gap {ascii(file)} passed={passed[file]} skipped={skipped[file]}")
    print(f"{len(expected)} files, {len(expected - passed.keys())} missing, "
          f"{sum(not passed[f] and skipped[f] > 0 for f in gaps)} fully skipped, "
          f"{sum(passed[f] > 0 for f in gaps)} partially skipped, {sum(skipped.values())} skips")
    return bool(gaps)


try:
    sys.exit(verify(Path(sys.argv[1]), int(sys.argv[2])))
except (ValueError, OSError, ET.ParseError) as error:
    sys.exit(f"Invalid queue evidence: {ascii(str(error))}")
