#!/usr/bin/env python3
"""공개하면 안 되는 것이 커밋에 들어가지 않게 막는다.

    Scripts/check-commits.py message <파일>    커밋할 때. Scripts/hooks/commit-msg가 부른다
    Scripts/check-commits.py push <원격>       올릴 때. Scripts/hooks/pre-push가 부른다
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
PERSON = re.compile(r"(.*?) ?<(.*)>")
HOME = re.compile(r"(?:/|\\)(?:Users|home)(?:/|\\{1,2})([A-Za-z0-9][\w.-]*)")
OPEN_HOMES = {"example", "test", "tester", "someone", "user", "me", "Shared"}
SECRET = re.compile(
    r"-----BEGIN [A-Z ]*PRIVATE KEY|sk-ant-[a-z]+\d\d-[\w-]{60}|sk-proj-[\w-]{40}|gh[pousr]_[A-Za-z0-9]{36}|github_pat_\w{40}"
    r"|AKIA[0-9A-Z]{16}|AIza[\w-]{35}|GOCSPX-[\w-]{20}|ya29\.[\w-]{20}|eyJ[\w-]{20,}\.eyJ[\w-]{20,}\.[\w-]{20}")
# 인증 키. 시험에는 RFC 6238 부록 B의 키와 널리 쓰이는 예시 키만 쓴다. 옮기기 QR의 내용은 시험 코드에서 만든다.
OTP = re.compile(r"otpauth-migration://[^\s\"'`]*data=[\w%+/=-]{20}|otpauth://[^\s\"'`]*secret=([A-Z2-7]{8,})"
                 r"|secret[\\\"'`]*\s*[:=]\s*[\\\"'`]+([A-Z2-7][A-Z2-7 -]{14,}[A-Z2-7])", re.I)
OPEN_OTP = {"GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", "JBSWY3DPEHPK3PXP"}
# 남의 저작권 표시에는 그 사람의 메일이 들어 있다.
NOTICES = {"LICENSE", "THIRD_PARTY_NOTICES.md"}
# 그림은 읽을 수 있는 글(만든 사람, 파일 위치)만 본다. 보이는 내용은 사람이 본다.
PICTURES = (".png", ".ico")
# --text가 없으면 글이 아니라고 판단한 파일의 내용이 나오지 않는다.
DIFF = ("--text", "--unified=0", "--no-ext-diff", "--no-textconv", "--no-color")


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
    if any(re.sub("[ -]", "", match[1] or match[2] or "").upper() not in OPEN_OTP for match in OTP.finditer(text)):
        yield "인증 키"
    if not allows_email:
        yield from (f"메일 {match[0]}" for match in EMAIL.finditer(text) if not OPEN_EMAIL.search(match[1]) and match[0] != "git@github.com")
    yield from (f"홈 폴더 {match[0]}" for match in HOME.finditer(text) if match[1] not in OPEN_HOMES)
    yield from (f"낱말 {word}" for word in words if word in text.lower())


def in_diff(diff, words):
    path = ""
    is_content = False
    # splitlines()는 줄 안에 든 다른 구분 문자에서도 나눠, 그 뒤가 더한 줄로 보이지 않는다.
    for line in diff.split("\n"):
        if line.startswith("diff --git "):
            is_content = False
            path = line.rpartition(" b/")[2]
            yield from (f"{path}: {problem}" for problem in problems(path, words))
        elif line.startswith("@@ "):
            is_content = True
        elif is_content and line.startswith("+"):
            if "\0" in line and not path.endswith(PICTURES):
                yield f"{path}: 글이 아닌 파일이라 안을 볼 수 없음"
            yield from (f"{path}: {problem}" for problem in problems(line[1:], words, path in NOTICES))


def in_message(message, words):
    if not TITLE.match(message):
        yield "제목은 `fix: keep alerts off after import`처럼 적습니다"
    if KOREAN.search(message):
        yield "커밋 메시지는 영어로 적습니다"
    yield from (f"커밋 메시지: {problem}" for problem in problems(message, words))


def in_people(people, words):
    for name, email in people:
        if not email.endswith("@users.noreply.github.com"):
            yield f"작성자 메일 {email}"
        yield from (f"작성자 이름: {problem}" for problem in problems(name, words))


def check_message(file, words):
    message = "\n".join(line for line in Path(file).read_text().split("\n") if not line.startswith("#")).strip()
    people = [PERSON.match(git("var", name)).groups() for name in ("GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT")]
    return [*in_message(message, words), *in_people(people, words), *in_diff(git("diff", "--cached", *DIFF), words)]


def in_tag(tag, words):
    header, _, body = git("cat-file", "tag", tag).partition("\n\n")
    people = [PERSON.match(line.removeprefix("tagger ")).groups() for line in header.split("\n") if line.startswith("tagger ")]
    return [*in_people(people, words), *problems(body, words)]


def check_push(remote, words):
    found = []
    for line in sys.stdin.read().splitlines():
        _, commit, name, _ = line.split()
        if not commit.strip("0"):
            continue
        here = [*problems(name, words), *(in_tag(commit, words) if git("cat-file", "-t", commit).strip() == "tag" else [])]
        found += [f"{name}: {problem}" for problem in here]
        # 다른 원격에만 있는 커밋은 이 원격에 처음 올라간다.
        for new in git("rev-list", commit, "--not", f"--remotes={remote}").split():
            message, *people = git("show", "-s", "--format=%B%x00%an <%ae>%x00%cn <%ce>", new).split("\0")
            people = [PERSON.match(person).groups() for person in people]
            diff = git("show", "--format=", "-m", "--first-parent", *DIFF, new)
            here = [*in_message(message.strip(), words), *in_people(people, words), *in_diff(diff, words)]
            found += [f"{new[:7]} {problem}" for problem in here]
    return found


def check_files(words):
    empty = git("hash-object", "-t", "tree", "/dev/null").strip()
    return list(in_diff(git("diff", *DIFF, empty), words))


def main(kind, *arguments):
    words = private_words()
    found = {"message": check_message, "push": check_push, "files": check_files}[kind](*arguments, words)
    for problem in dict.fromkeys(found):
        print(problem, file=sys.stderr)
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
