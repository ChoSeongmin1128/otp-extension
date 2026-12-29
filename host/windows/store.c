// 브라우저 프로필끼리 계정을 함께 쓰게, 윈도우 계정으로 암호화한 파일 하나를 읽고 쓴다.
// 브라우저가 부를 때만 켜지고 한 번 답하면 끝난다.
#include <windows.h>
#include <dpapi.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

typedef struct { char *text; DWORD size; } Text;

static wchar_t data_file[MAX_PATH], fresh_file[MAX_PATH], lock_file[MAX_PATH];

static void *room(size_t size) {
  void *memory = calloc(1, size + 1);
  if (!memory) ExitProcess(1);
  return memory;
}

static BOOL transfer(HANDLE file, char *bytes, DWORD size, BOOL writing) {
  while (size) {
    DWORD done = 0;
    if (!(writing ? WriteFile(file, bytes, size, &done, NULL) : ReadFile(file, bytes, size, &done, NULL)) || !done) return FALSE;
    bytes += done;
    size -= done;
  }
  return TRUE;
}

static DWORD read_data(Text *data) {
  HANDLE file = CreateFileW(data_file, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
  data->text = "";
  data->size = 0;
  if (file == INVALID_HANDLE_VALUE) return GetLastError() == ERROR_FILE_NOT_FOUND ? ERROR_SUCCESS : GetLastError();
  DATA_BLOB sealed = { GetFileSize(file, NULL), NULL }, open;
  sealed.pbData = room(sealed.cbData);
  BOOL read = transfer(file, (char *)sealed.pbData, sealed.cbData, FALSE);
  CloseHandle(file);
  if (!read) return ERROR_READ_FAULT;
  if (!CryptUnprotectData(&sealed, NULL, NULL, NULL, NULL, CRYPTPROTECT_UI_FORBIDDEN, &open)) return GetLastError();
  data->text = (char *)open.pbData;
  data->size = open.cbData;
  return ERROR_SUCCESS;
}

static DWORD write_data(Text data) {
  DATA_BLOB open = { data.size, (BYTE *)data.text }, sealed;
  if (!CryptProtectData(&open, NULL, NULL, NULL, NULL, CRYPTPROTECT_UI_FORBIDDEN, &sealed)) return GetLastError();
  HANDLE file = CreateFileW(fresh_file, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, 0, NULL);
  if (file == INVALID_HANDLE_VALUE) return GetLastError();
  BOOL written = transfer(file, (char *)sealed.pbData, sealed.cbData, TRUE) && FlushFileBuffers(file);
  DWORD error = written ? ERROR_SUCCESS : GetLastError();
  CloseHandle(file);
  if (!written) return error;
  return MoveFileExW(fresh_file, data_file, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) ? ERROR_SUCCESS : GetLastError();
}

static unsigned hex4(const char *at) {
  char digits[5] = { at[0], at[1], at[2], at[3], 0 };
  return strtoul(digits, NULL, 16);
}

static char *put_utf8(char *out, unsigned code) {
  if (code < 0x80) *out++ = (char)code;
  else if (code < 0x800) { *out++ = (char)(0xC0 | code >> 6); *out++ = (char)(0x80 | (code & 63)); }
  else if (code < 0x10000) { *out++ = (char)(0xE0 | code >> 12); *out++ = (char)(0x80 | (code >> 6 & 63)); *out++ = (char)(0x80 | (code & 63)); }
  else { *out++ = (char)(0xF0 | code >> 18); *out++ = (char)(0x80 | (code >> 12 & 63)); *out++ = (char)(0x80 | (code >> 6 & 63)); *out++ = (char)(0x80 | (code & 63)); }
  return out;
}

// 따옴표 안의 글을 풀고, 닫는 따옴표 다음 자리를 돌려준다. 글이 끊겼으면 NULL이다.
static const char *unquote(const char *at, const char *end, Text *value) {
  if (at >= end || *at++ != '"') return NULL;
  char *out = value->text = room(end - at);
  while (at < end && *at != '"') {
    if (*at != '\\') { *out++ = *at++; continue; }
    if (end - at < 2) return NULL;
    char kind = at[1];
    at += 2;
    const char *known = kind ? strchr("b\bf\fn\nr\rt\t", kind) : NULL;
    if (kind != 'u') { *out++ = known ? known[1] : kind; continue; }
    if (end - at < 4) return NULL;
    unsigned code = hex4(at);
    at += 4;
    if (code >= 0xD800 && code < 0xDC00 && end - at >= 6 && at[0] == '\\' && at[1] == 'u') {
      code = 0x10000 + ((code - 0xD800) << 10) + (hex4(at + 2) - 0xDC00);
      at += 6;
    }
    out = put_utf8(out, code);
  }
  value->size = (DWORD)(out - value->text);
  return at < end ? at + 1 : NULL;
}

// 받는 글은 {"이름":"값", ...}뿐이다.
static BOOL parse(const char *at, const char *end, Text *previous, Text *next, BOOL *writing) {
  if (at >= end || *at++ != '{') return FALSE;
  while (at < end && *at != '}') {
    Text name, value;
    if (*at == ',') at++;
    at = unquote(at, end, &name);
    if (!at || at >= end || *at++ != ':') return FALSE;
    at = unquote(at, end, &value);
    if (!at) return FALSE;
    if (!strcmp(name.text, "previous")) *previous = value;
    if (!strcmp(name.text, "next")) { *next = value; *writing = TRUE; }
  }
  return at < end;
}

static int reply(const char *name, Text value) {
  char *message = room((size_t)value.size * 6 + 32), *out = message + 4;
  out += wsprintfA(out, "{\"%s\":\"", name);
  for (DWORD i = 0; i < value.size; i++) {
    unsigned char letter = value.text[i];
    if (letter < 32) out += wsprintfA(out, "\\u%04x", letter);
    else {
      if (letter == '"' || letter == '\\') *out++ = '\\';
      *out++ = letter;
    }
  }
  *out++ = '"';
  *out++ = '}';
  DWORD size = (DWORD)(out - message - 4);
  memcpy(message, &size, 4);
  return transfer(GetStdHandle(STD_OUTPUT_HANDLE), message, size + 4, TRUE) ? 0 : 1;
}

static int fail(DWORD error) {
  char text[32];
  Text reason = { text, (DWORD)wsprintfA(text, "Windows %lu", error) };
  return reply("error", reason);
}

int main(void) {
  DWORD size = 0;
  HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
  if (!transfer(input, (char *)&size, 4, FALSE)) return 1;
  char *message = room(size);
  Text previous = { "", 0 }, next = { "", 0 }, current;
  BOOL writing = FALSE;
  if (!transfer(input, message, size, FALSE) || !parse(message, message + size, &previous, &next, &writing)) return 1;

  DWORD length = GetModuleFileNameW(NULL, data_file, MAX_PATH);
  wchar_t *name = wcsrchr(data_file, L'\\');
  if (!length || length >= MAX_PATH - 16 || !name) return 1;
  wcscpy_s(name + 1, 16, L"accounts.dat");
  wcscpy_s(fresh_file, MAX_PATH, data_file);
  wcscat_s(fresh_file, MAX_PATH, L".new");
  wcscpy_s(lock_file, MAX_PATH, data_file);
  wcscat_s(lock_file, MAX_PATH, L".lock");

  // 두 프로필이 함께 저장할 때 차례를 지킨다. 프로그램이 끝나면 윈도우가 풀어 준다.
  // 이름 붙은 뮤텍스는 로그인 세션마다 따로라 파일을 잠근다.
  OVERLAPPED whole = { 0 };
  HANDLE turn = CreateFileW(lock_file, GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_ALWAYS, 0, NULL);
  if (turn == INVALID_HANDLE_VALUE || !LockFileEx(turn, LOCKFILE_EXCLUSIVE_LOCK, 0, 1, 0, &whole)) return fail(GetLastError());
  DWORD error = read_data(&current);
  if (error) return fail(error);
  if (!writing) return reply("data", current);
  if (previous.size != current.size || memcmp(previous.text, current.text, current.size)) return reply("changed", (Text){ "1", 1 });
  error = write_data(next);
  return error ? fail(error) : reply("data", next);
}
