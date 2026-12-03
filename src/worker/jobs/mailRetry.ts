const retryLimit = 5
const exhausted = Number.MAX_SAFE_INTEGER

export const nextAttemptSql = `CASE WHEN attempts + 1 >= ${retryLimit} THEN ${exhausted} ELSE ? + 60000 * (1 << attempts) END`
