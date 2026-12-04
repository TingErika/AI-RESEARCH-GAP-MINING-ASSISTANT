/* 标签、笔记和不相关标记的本机备份。v0.1（TB401、TB402、P36）。 */

export const MARKS_BACKUP_KIND = "fgm-tags-notes";
export const MARKS_BACKUP_VERSION = 1;

export function normalizeMark(value) {
  const v = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return {
    tags: Array.isArray(v.tags) ? [...new Set(v.tags.filter(x => typeof x === "string").map(x => x.trim()).filter(Boolean))] : [],
    note: typeof v.note === "string" ? v.note : "",
    irrelevant: v.irrelevant === true,
  };
}

export function makeMarksBackup(marks, names = {}, now = new Date()) {
  const out = Object.create(null);
  for (const [fingerprint, value] of Object.entries(marks || {})) {
    if (!fingerprint || fingerprint === "__proto__" || fingerprint === "constructor" || fingerprint === "prototype") continue;
    const name = names[fingerprint];
    out[fingerprint] = { ...normalizeMark(value), ...(typeof name === "string" && name ? { name } : {}) };
  }
  return { kind: MARKS_BACKUP_KIND, version: MARKS_BACKUP_VERSION, exportedAt: now.toISOString(), marks: out };
}

export function parseMarksBackup(text) {
  let value;
  try { value = JSON.parse(String(text)); } catch { throw new Error("备份文件不是有效的 JSON，请重新选择"); }
  if (!value || typeof value !== "object" || Array.isArray(value) || value.kind !== MARKS_BACKUP_KIND || value.version !== MARKS_BACKUP_VERSION || !value.marks || typeof value.marks !== "object" || Array.isArray(value.marks)) throw new Error("备份文件格式或版本不受支持");
  const marks = Object.create(null), names = {};
  for (const [fingerprint, raw] of Object.entries(value.marks)) {
    if (["__proto__", "prototype", "constructor"].includes(fingerprint) || !/^[A-Za-z0-9:_.-]{1,300}$/.test(fingerprint) || !raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("备份里有无效的文献指纹或条目");
    if (!Array.isArray(raw.tags) || raw.tags.some(x => typeof x !== "string") || raw.tags.length > 50 || typeof raw.note !== "string" || raw.note.length > 100000 || typeof raw.irrelevant !== "boolean") throw new Error("备份里的标签、笔记或不相关标记格式不正确");
    marks[fingerprint] = normalizeMark(raw);
    if (typeof raw.name === "string" && raw.name) names[fingerprint] = raw.name;
  }
  return { marks, names };
}

export async function restoreMarksBackup(store, text) {
  const { marks } = parseMarksBackup(text);
  for (const [fingerprint, mark] of Object.entries(marks)) await store.marks.set(fingerprint, mark);
  return Object.keys(marks).length;
}

export async function clearMarks(store) {
  const keys = Object.keys(store.marks.all());
  for (const key of keys) await store.marks.remove(key);
  return keys.length;
}
