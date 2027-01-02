"""One part of the whole suite, for running it in several jobs at once (.github/workflows/tests.yml):
    python -W ignore tests/part.py 2/3      every third test, starting at the second
The parts of a split run each test exactly once between them. Run from the top folder."""
import sys
import unittest


def part(tests, which):
    k, n = map(int, which.split("/"))
    if not 1 <= k <= n:
        raise SystemExit(f"No part {which}")
    return tests[k - 1::n]


def every(suite):
    for t in suite:
        if isinstance(t, unittest.TestSuite):
            yield from every(t)
        else:
            yield t


if __name__ == "__main__":
    which = sys.argv.pop(1)
    tests = list(every(unittest.defaultTestLoader.discover("tests")))
    mine = part(tests, which)
    print(f"Part {which}: {len(mine)} of {len(tests)} tests", file=sys.stderr, flush=True)
    sys.exit(not unittest.TextTestRunner().run(unittest.TestSuite(mine)).wasSuccessful())
