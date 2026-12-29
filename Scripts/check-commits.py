#!/usr/bin/env python3
"""공개하면 안 되는 것이 커밋에 들어가지 않게 막는다.

    Scripts/check-commits.py message <파일>    커밋할 때. Scripts/hooks/commit-msg가 부른다
    Scripts/check-commits.py push <주소>       GitHub에 올릴 때. Scripts/hooks/pre-push가 부른다
    Scripts/check-commits.py files             지금 있는 파일 모두

켜기: git config core.hooksPath Scripts/hooks
밖에 적으면 안 되는 낱말은 저장소에 올리지 않는 .local/private-words.txt에 한 줄씩 적는다.
"""

from pathlib import Path
import re
import subprocess
import sys

TITLE = re.compile(r"(feat|fix|refactor|perf|style|test|docs|build|ci|chore)(\([a-z0-9-]+\))?!?: \S|Merge |Revert ")
KOREAN = re.compile(r"[ㄱ-ㅎㅏ-ㅣ가-힣]")
EMAIL = re.compile(r"[\w.+-]+@([\w-]+(?:\.[\w-]+)+)", re.ASCII)
OPEN_EMAIL = re.compile(r"(^|\.)example(\.(com|org|net))?$|^users\.noreply\.github\.com$|\.(png|svg|jpg)$", re.I)
HOME = re.compile(r"(?:/|\\)(?:Users|home)(?:/|\\{1,2})([A-Za-z0-9][\w.-]*)")
OPEN_HOMES = {"example", "test", "tester", "someone", "user", "me", "Shared"}
SECRET = re.compile(
    r"-----BEGIN [A-Z ]*PRIVATE KEY|sk-ant-[a-z]+\d\d-[\w-]{60}|sk-proj-[\w-]{40}|gh[pousr]_[A-Za-z0-9]{36}|github_pat_\w{40}"
    r"|AKIA[0-9A-Z]{16}|AIza[\w-]{35}|GOCSPX-[\w-]{20}|ya29\.[\w-]{20}|eyJ[\w-]{20,}\.eyJ[\w-]{20,}\.[\w-]{20}")
# 인증 키. 시험에는 RFC 6238 부록 B의 키와 널리 쓰이는 예시 키만 쓴다. 옮기기 QR의 내용은 시험 코드에서 만든다.
OTP = re.compile(r"otpauth-migration://[^\s\"'`]*data=[\w%+/=-]{20}|otpauth://[^\s\"'`]*secret=([A-Z2-7]{8,})", re.I)
OPEN_OTP = {"GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", "JBSWY3DPEHPK3PXP"}
# 남의 저작권 표시에는 그 사람의 메일이 들어 있다.
NOTICES = {"LICENSE", "THIRD_PARTY_NOTICES.md"}


def git(*arguments):
    result = subprocess.run(["git", "-c", "core.quotePath=false", *arguments], capture_output=True, check=True)
    return result.stdout.decode(errors="replace")


def private_words():
    shared = Path(git("rev-parse", "--path-format=absolute", "--git-common-dir").strip())
    file = shared.parent / ".local/private-words.txt"
    return [word.strip().lower() for word in file.read_text().splitlines() if word.strip()] if file.exists() else []


def problems(text, words, allows_email=False):
    if SECRET.search(text):
        yield "키나 토큰"
    if any((match[1] or "").upper() not in OPEN_OTP for match in OTP.finditer(text)):
        yield "인증 키"
    if not allows_email:
        yield from (f"메일 {match[0]}" for match in EMAIL.finditer(text) if not OPEN_EMAIL.search(match[1]) and match[0] != "git@github.com")
    yield from (f"홈 폴더 {match[0]}" for match in HOME.finditer(text) if match[1] not in OPEN_HOMES)
    yield from (f"낱말 {word}" for word in words if word in text.lower())


def in_diff(diff, words):
    path = ""
    for line in diff.splitlines():
        if line.startswith("diff --git "):
            path = line.rpartition(" b/")[2]
            yield from (f"{path}: {problem}" for problem in problems(path, words))
        elif line.startswith("+") and not line.startswith("+++ "):
            yield from (f"{path}: {problem}" for problem in problems(line[1:], words, path in NOTICES))


def in_message(message, words):
    if not TITLE.match(message):
        yield "제목은 `fix: keep alerts off after import`처럼 적습니다"
    if KOREAN.search(message):
        yield "커밋 메시지는 영어로 적습니다"
    yield from (f"커밋 메시지: {problem}" for problem in problems(message, words))


def in_people(emails):
    return (f"작성자 메일 {email}" for email in sorted(set(emails)) if not email.endswith("@users.noreply.github.com"))


def check_message(file, words):
    message = "\n".join(line for line in Path(file).read_text().splitlines() if not line.startswith("#")).strip()
    people = [re.search(r"<(.*)>", git("var", name))[1] for name in ("GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT")]
    diff = git("diff", "--cached", "--unified=0", "--no-ext-diff", "--no-textconv", "--no-color")
    return [*in_message(message, words), *in_people(people), *in_diff(diff, words)]


def check_push(address, words):
    # SSH 별칭을 쓰면 주소에 github.com이 없다.
    if "github" not in address:
        return []
    found = []
    for line in sys.stdin.read().splitlines():
        commit = line.split()[1]
        if not commit.strip("0"):
            continue
        for new in git("rev-list", commit, "--not", "--remotes").split():
            message, _, people = git("show", "-s", "--format=%B%x00%ae %ce", new).partition("\0")
            diff = git("show", "--format=", "-m", "--first-parent", "--unified=0", "--no-ext-diff", "--no-textconv", "--no-color", new)
            here = [*in_message(message.strip(), words), *in_people(people.split()), *in_diff(diff, words)]
            found += [f"{new[:7]} {problem}" for problem in here]
    return found


def check_files(words):
    empty = git("hash-object", "-t", "tree", "/dev/null").strip()
    return list(in_diff(git("diff", "--unified=0", "--no-ext-diff", "--no-textconv", "--no-color", empty), words))


def main(kind, *arguments):
    words = private_words()
    found = {"message": check_message, "push": check_push, "files": check_files}[kind](*arguments, words)
    for problem in dict.fromkeys(found):
        print(problem, file=sys.stderr)
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
