// Only the signed-in user's upload list is eligible. A search hit, favorite,
// playlist entry or match suggestion is never a file-library grant.
export function cloudFiles(response) {
  const body = response?.body;
  const rows = (body?.data ?? body)?.list;
  if (response?.status !== 200 || !Array.isArray(rows)
      || (body.status != null && Number(body.status) !== 1)
      || Number(body.error_code ?? 0) !== 0) throw new Error('无法读取酷狗云盘。');
  return rows;
}

export async function listFiles(userCloud, cookie, selected) {
  const files = new Map();
  const pagesize = 100;
  for (let page = 1; page <= 10; page++) {
    const response = await userCloud({ cookie, page, pagesize });
    const data = response.body?.data ?? response.body;
    const list = cloudFiles(response);
    const before = files.size;
    for (const row of list.slice(0, pagesize)) {
      const id = row?.kv_id;
      if ((typeof id === 'string' || Number.isSafeInteger(id)) && /^[1-9]\d{0,19}$/.test(id)) files.set(String(id), row);
    }
    if (selected?.every(id => files.has(id))) break;
    const total = Number(data.list_count ?? data.count);
    if (files.size === before || (total > 0 ? files.size >= total : list.length < pagesize)) break;
  }
  return [...files.values()];
}
