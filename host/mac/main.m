// 브라우저 프로필끼리 계정을 함께 쓰게, 맥의 키체인에 항목 하나를 두고 읽고 쓴다.
// 브라우저가 부를 때만 켜지고 한 번 답하면 끝난다.
#import <Foundation/Foundation.h>
#import <LocalAuthentication/LocalAuthentication.h>
#import <Security/Security.h>
#include <libproc.h>
#include <mach-o/dyld.h>
#include <sys/file.h>

// 다른 프로그램이 이 프로그램을 바로 불러 키를 꺼내지 못하게 한다.
// 같은 사용자의 프로그램이 이 확장을 노리면 막지 못한다. 브라우저를 새로 띄워 같은 ID의 확장을 넣거나, 확장과 등록 파일을 고치거나, 키체인 항목을 먼저 만들어 둘 수 있다.
static NSString *const kBrowsers = @"anchor apple generic and ((identifier \"com.citrolabs.ego.lite\" and certificate leaf[subject.OU] = \"JGQLC6YQYJ\") or (identifier \"com.google.Chrome\" and certificate leaf[subject.OU] = \"EQHXZ8M8AV\"))";

// 커널이 프로세스마다 적어 두는 값. SDK의 헤더에는 없고 XNU의 proc_info_private.h에 있다.
struct Process {
  uint8_t uuid[16];
  uint64_t identifier, parent;
  int32_t version, versionOfParentAtStart;
  uint64_t reserved[2];
};
enum { kProcess = 17 };

// 이 프로그램을 부른 뒤 exec으로 브라우저가 된 프로그램은 PID가 그대로라 서명으로는 가릴 수 없다. exec하면 version이 바뀐다.
static BOOL parentIsUnchanged(void) {
  struct Process here, parent;
  return proc_pidinfo(getpid(), kProcess, 1, &here, sizeof here) == sizeof here &&
         proc_pidinfo(getppid(), kProcess, 1, &parent, sizeof parent) == sizeof parent &&
         here.versionOfParentAtStart == parent.version;
}

static BOOL calledByBrowser(void) {
  SecCodeRef code = NULL;
  SecRequirementRef requirement = NULL;
  NSDictionary *parent = @{(__bridge id)kSecGuestAttributePid : @(getppid())};
  return SecCodeCopyGuestWithAttributes(NULL, (__bridge CFDictionaryRef)parent, kSecCSDefaultFlags, &code) == errSecSuccess &&
         SecRequirementCreateWithString((__bridge CFStringRef)kBrowsers, kSecCSDefaultFlags, &requirement) == errSecSuccess &&
         SecCodeCheckValidity(code, kSecCSDefaultFlags, requirement) == errSecSuccess && parentIsUnchanged();
}

static NSMutableDictionary *item(void) {
  NSMutableDictionary *query = [@{
    (__bridge id)kSecClass : (__bridge id)kSecClassGenericPassword,
    (__bridge id)kSecAttrService : @"otp-extension",
    (__bridge id)kSecAttrAccount : @"accounts",
  } mutableCopy];
#ifdef TEST_KEYCHAIN
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
  SecKeychainRef keychain = NULL;
  if (SecKeychainOpen(TEST_KEYCHAIN, &keychain) != errSecSuccess || SecKeychainUnlock(keychain, 4, "test", true) != errSecSuccess) exit(1);
  SecKeychainSetUserInteractionAllowed(false);
  query[(__bridge id)kSecMatchSearchList] = @[ (__bridge id)keychain ];
#pragma clang diagnostic pop
#endif
  return query;
}

static OSStatus readItem(NSString **data) {
  NSMutableDictionary *query = item();
  query[(__bridge id)kSecReturnData] = @YES;
  CFTypeRef found = NULL;
  OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &found);
  *data = status == errSecSuccess ? [[NSString alloc] initWithData:CFBridgingRelease(found) encoding:NSUTF8StringEncoding] : @"";
  return status == errSecItemNotFound ? errSecSuccess : status;
}

static OSStatus writeItem(NSString *data) {
  NSDictionary *value = @{(__bridge id)kSecValueData : [data dataUsingEncoding:NSUTF8StringEncoding]};
  OSStatus status = SecItemUpdate((__bridge CFDictionaryRef)item(), (__bridge CFDictionaryRef)value);
  if (status != errSecItemNotFound) return status;
  NSMutableDictionary *added = item();
  NSArray *keychains = added[(__bridge id)kSecMatchSearchList];
  [added removeObjectForKey:(__bridge id)kSecMatchSearchList];
  if (keychains) added[(__bridge id)kSecUseKeychain] = keychains.firstObject;
  added[(__bridge id)kSecAttrLabel] = @"인증 코드 확장";
  [added addEntriesFromDictionary:value];
  return SecItemAdd((__bridge CFDictionaryRef)added, NULL);
}

// 두 프로필이 함께 저장할 때 차례를 지킨다. 프로그램 파일은 새로 넣을 때 바뀌므로 따로 둔 파일을 잠근다.
static void waitForTurn(void) {
  char path[PATH_MAX];
  uint32_t size = sizeof path - 8;
  if (_NSGetExecutablePath(path, &size) != 0) exit(1);
  strcat(path, ".lock");
  int file = open(path, O_CREAT | O_RDWR | O_NOFOLLOW | O_CLOEXEC, 0600);
  if (file < 0 || flock(file, LOCK_EX) != 0) exit(1);
}

static NSDictionary *failure(OSStatus status) {
  NSString *reason = CFBridgingRelease(SecCopyErrorMessageString(status, NULL));
  return @{@"error" : [NSString stringWithFormat:@"%@ (%d)", reason ?: @"", (int)status]};
}

// 확장에 잠금이 없어, 키가 나가는 QR과 파일에서만 맥이 로그인 암호나 지문을 받는다.
static NSDictionary *confirm(NSString *reason) {
  LAContext *context = [LAContext new];
#ifdef TEST_KEYCHAIN
  context.interactionNotAllowed = YES;
#endif
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  __block NSDictionary *result = nil;
  [context evaluatePolicy:LAPolicyDeviceOwnerAuthentication localizedReason:reason reply:^(BOOL confirmed, NSError *error) {
    result = confirmed || error.code == LAErrorUserCancel ? @{@"confirmed" : @(confirmed)} : @{@"error" : error.localizedDescription ?: @""};
    dispatch_semaphore_signal(done);
  }];
  dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
  return result;
}

static NSDictionary *answer(NSDictionary *message) {
  if (!calledByBrowser()) return @{@"error" : @"허용하지 않은 프로그램이 부름"};
  if (message[@"confirm"]) return confirm(message[@"confirm"]);
  NSString *next = message[@"next"];
  if (next) waitForTurn();
  NSString *current = nil;
  OSStatus status = readItem(&current);
  if (status != errSecSuccess) return failure(status);
  if (!next) return @{@"data" : current};
  if (![current isEqualToString:message[@"previous"]]) return @{@"changed" : @YES};
  status = writeItem(next);
  return status == errSecSuccess ? @{@"data" : next} : failure(status);
}

int main(void) {
  @autoreleasepool {
    NSFileHandle *input = NSFileHandle.fileHandleWithStandardInput;
    uint32_t size = 0;
    NSData *head = [input readDataOfLength:sizeof size];
    if (head.length != sizeof size) return 1;
    [head getBytes:&size length:sizeof size];
    NSData *body = [input readDataOfLength:size];
    NSDictionary *message = [NSJSONSerialization JSONObjectWithData:body options:0 error:NULL];
    if (body.length != size || ![message isKindOfClass:NSDictionary.class]) return 1;
    NSData *reply = [NSJSONSerialization dataWithJSONObject:answer(message) options:0 error:NULL];
    size = (uint32_t)reply.length;
    NSMutableData *output = [NSMutableData dataWithBytes:&size length:sizeof size];
    [output appendData:reply];
    [NSFileHandle.fileHandleWithStandardOutput writeData:output];
  }
  return 0;
}
