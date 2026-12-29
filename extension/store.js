const { local } = chrome.storage;

export const read = async () => (await local.get({ accounts: [] })).accounts;

// 첫 화면과 가져오기 탭이 함께 저장해도 한쪽이 지워지지 않게 차례로 고친다.
export const update = (change) => navigator.locks.request("accounts", async () => {
  // 페이지에 넣은 채우기 코드가 저장한 키를 읽지 못하게 한다.
  await local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  const accounts = change(await read());
  await local.set({ accounts });
  return accounts;
});

export async function add(added) {
  let count = 0;
  const accounts = await update((all) => {
    const merged = all.map((one) => ({ ...one }));
    for (const one of added) {
      const same = merged.find((other) => other.secret === one.secret && other.issuer === one.issuer && other.name === one.name);
      if (same) same.hosts = [...new Set([...same.hosts, ...one.hosts])];
      else {
        merged.push({ ...one, id: crypto.randomUUID() });
        count += 1;
      }
    }
    return merged;
  });
  return { accounts, count };
}
