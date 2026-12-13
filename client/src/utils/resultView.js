// Defensive normalisers shared by the Results page, its PDF view and tests.
// Persisted results may hold arrays, Mongoose-style Maps (serialised objects),
// legacy rows or nothing at all. These helpers ALWAYS return a predictable
// type so `.map()` is only ever called on a real array.

export const asArray = (value) => {
  if (Array.isArray(value)) return value.filter(Boolean);
  if (value instanceof Map) {
    return [...value.entries()].map(([key, v]) => (
      v && typeof v === 'object' && !Array.isArray(v) ? { key, ...v } : { key, value: v }
    ));
  }
  if (value && typeof value === 'object') {
    return Object.entries(value).map(([key, v]) => (
      v && typeof v === 'object' && !Array.isArray(v) ? { key, ...v } : { key, value: v }
    ));
  }
  return [];
};

export const asObject = (value) => {
  if (value instanceof Map) return Object.fromEntries(value);
  if (Array.isArray(value)) {
    return Object.fromEntries(value.filter(Boolean).map((row) => [
      String(row.key ?? row.name ?? ''),
      row.score ?? row.value ?? row
    ]));
  }
  return value && typeof value === 'object' ? value : {};
};

export const asNumber = (value) => {
  if (value === null || value === undefined || value === '' || value === false) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

// Component definitions for the table header: [{ key, name, max }, ...]
export const componentsOf = (result, scheme) => {
  const raw = asArray(result?.components);
  if (raw.length) {
    return raw
      .filter((c) => c && (c.name || c.key))
      .map((c, i) => ({
        key: String(c.key ?? c.name ?? i),
        name: String(c.name ?? c.key ?? `Component ${i + 1}`),
        max: asNumber(c.max) ?? 0,
        type: String(c.type || '')
      }));
  }
  return asArray(scheme?.components || result?.scheme?.components)
    .filter((c) => c && (c.name || c.key))
    .map((c, i) => ({
      key: String(c.key ?? c.name ?? i),
      name: String(c.name ?? c.key ?? `Component ${i + 1}`),
      max: asNumber(c.max) ?? 0,
      type: String(c.type || '')
    }));
};

// Normalise one subject row. Never turns a pending mark into zero.
export const subjectOf = (row, components) => {
  const parts = asArray(row?.parts);
  const partMap = asObject(parts);
  const withheld = Boolean(row?.withheld) || /withheld/i.test(String(row?.status || ''));
  const pending = Boolean(row?.pending) || row?.status === 'Pending External' || row?.status === 'Result Awaited';
  const absent = Boolean(row?.absent);
  // Published internal marks stay visible even while the external result is
  // awaited — only withheld results hide marks entirely.
  const internal = withheld ? null : asNumber(row?.internal ?? partMap.internal?.score);
  const external = withheld || pending ? null : asNumber(row?.external ?? partMap.external?.score);
  const total = withheld || pending ? null : asNumber(row?.total ?? row?.obtained ?? row?.marks);
  const max = asNumber(row?.max) ?? components.reduce((n, c) => n + c.max, 0) ?? 100;
  const percentage = withheld || pending ? null : asNumber(row?.percentage)
    ?? (max && total !== null ? Math.round((total / max) * 1000) / 10 : null);
  const grade = withheld || pending ? (absent ? 'AB' : '—') : String(row?.grade || (absent ? 'AB' : ''));

  return {
    ...row,
    subjectId: row?.subjectId || row?.subjectCode || '',
    subjectCode: row?.subjectCode || row?.subjectId || '',
    name: row?.name || row?.subjectName || row?.subjectId || '',
    subjectName: row?.subjectName || row?.name || row?.subjectId || '',
    parts: components.map((c) => {
      const source = partMap[c.key] ?? parts.find((p) => p.key === c.key);
      const raw = source && typeof source === 'object' ? (source.score ?? source.value) : source;
      return { ...c, score: withheld || pending ? null : asNumber(raw) };
    }),
    credits: asNumber(row?.credits) ?? 0,
    internal,
    external,
    practical: parts.find((p) => /practical|lab|viva/i.test(String(p.key)))
      ? asNumber(partMap[parts.find((p) => /practical|lab|viva/i.test(String(p.key))).key]?.score) : null,
    total,
    obtained: total,
    max,
    percentage,
    grade,
    points: asNumber(row?.points),
    pass: Boolean(row?.pass ?? row?.passed) && !pending && !withheld && !absent,
    absent,
    pending,
    withheld,
    status: row?.status || (withheld ? 'Withheld' : pending ? 'Result Awaited'
      : absent ? 'Absent' : (row?.pass ?? row?.passed) ? 'Pass' : 'Fail')
  };
};

/** Normalise the entire GET /api/results/me payload for rendering. */
export const normalizeResults = (data) => {
  const payload = data && typeof data === 'object' ? data : {};
  const student = payload.student && typeof payload.student === 'object' ? payload.student : {};
  const results = asArray(payload.results).map((result) => {
    const components = componentsOf(result);
    const subjects = asArray(result?.subjects).map((row) => subjectOf(row, components));
    const pending = subjects.some((s) => s.pending);
    const withheld = subjects.some((s) => s.withheld);
    const status = withheld ? 'Withheld' : pending ? 'Pending' : 'Published';
    return {
      ...result,
      semesterId: result?.semesterId || '',
      semesterName: result?.semesterName || result?.semesterId || '',
      components,
      subjects,
      pending,
      withheld,
      status,
      finalStatus: status,
      overallStatus: status,
      publishedAt: result?.publishedAt || null,
      version: asNumber(result?.version) ?? 1,
      sgpa: asNumber(result?.sgpa),
      overallPercentage: asNumber(result?.overallPercentage),
      backlogs: asArray(result?.backlogs),
      credits: asNumber(result?.credits) ?? 0,
      earnedCredits: asNumber(result?.earnedCredits) ?? 0,
      passed: subjects.length > 0 && subjects.every((s) => s.pass)
    };
  });
  return {
    ...payload,
    student: {
      rollno: student.rollno || '',
      name: student.name || '',
      enroll: student.enroll || '',
      courseName: student.courseName || student.department || '',
      department: student.department || student.courseName || '',
      semesterName: student.semesterName || ''
    },
    institutionName: payload.institutionName || '',
    examTitle: payload.examTitle || '',
    results,
    cgpa: asNumber(payload.cgpa)
  };
};

export const display = (value, fallback = '—') => {
  if (value === null || value === undefined || value === '' || (typeof value === 'number' && Number.isNaN(value))) return fallback;
  return String(value);
};
