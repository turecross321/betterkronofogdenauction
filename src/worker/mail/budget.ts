import { stockholmDay } from '../../shared/stockholm'

export const day = 86_400_000
export const nextMailDay = (now: number) => (Math.floor(now / day) + 1) * day

// Each SMTP attempt has exactly one recipient. Reserving before sending also counts uncertain failures.
// The notification pool cannot consume login capacity, and low-priority tiers have nested ceilings.
export function reserveLogin(db: D1Database, email: string, addressKey: string, now: number, cap: number, ipKey: string | null = null) {
  return db.prepare(`
    INSERT INTO mail_daily (day, login, signup)
    SELECT ?1, 1, new_address FROM (
      SELECT NOT EXISTS (SELECT 1 FROM users WHERE email = ?2) AS new_address
    ) WHERE (new_address = 0 OR (SELECT COUNT(*) FROM users) < ?3)
      AND NOT EXISTS (SELECT 1 FROM login_limits WHERE key = ?4 AND expires_at > ?5)
      AND NOT EXISTS (SELECT 1 FROM login_limits WHERE key = ?6 AND count >= 8)
    ON CONFLICT(day) DO UPDATE SET login = login + 1, signup = signup + excluded.signup
    WHERE login < 40 AND (excluded.signup = 0 OR signup < 25)
    RETURNING login
  `).bind(Math.floor(now / day), email, cap, addressKey, now, ipKey)
}

export async function takeMailBudget(db: D1Database, user: number, now: number, urgent: boolean | 'favorite' | 'digest' = false) {
  const tier = urgent === 'digest' ? 'digest' : urgent ? 'urgent' : 'searches'
  const dailyLimit = 'urgent + searches + digest >= 80' +
    (tier === 'urgent' ? '' : ' OR searches + digest >= 40') +
    (tier === 'digest' ? ' OR digest >= 12' : '')
  const date = Math.floor(now / day)
  const [reservation] = await db.batch([
    db.prepare(`
      INSERT INTO mail_budgets
      SELECT ?1, ?2, 1 WHERE EXISTS (SELECT 1 FROM users WHERE id = ?1 AND mail_opt_out = 0)
        AND NOT EXISTS (SELECT 1 FROM mail_daily WHERE day = ?2 AND (${dailyLimit}))
      ON CONFLICT(user_id) DO UPDATE SET day = ?2, count = CASE WHEN day = ?2 THEN count + 1 ELSE 1 END
      WHERE day < ?2 OR (day = ?2 AND count < 8
        - CASE WHEN ?3 IN (0, 3) AND EXISTS (SELECT 1 FROM alert_prefs WHERE user_id = ?1 AND enabled = 1) THEN 2 ELSE 0 END
        - CASE WHEN ?3 != 2 AND EXISTS (SELECT 1 FROM favorites f JOIN items i ON i.id = f.item_id
          WHERE f.user_id = ?1 AND f.removed = 0 AND i.status = 'active') THEN 2 ELSE 0 END
        - CASE WHEN ?3 = 0 AND EXISTS (SELECT 1 FROM users WHERE id = ?1 AND digest_enabled = 1
          AND (digest_day < ?4 OR digest_due_at < 9007199254740991)) THEN 1 ELSE 0 END)
      RETURNING count
    `).bind(user, date, urgent === 'digest' ? 3 : urgent === 'favorite' ? 2 : Number(urgent), stockholmDay(now)),
    db.prepare(`
      INSERT INTO mail_daily (day, ${tier}) SELECT ?, 1 WHERE changes() = 1
      ON CONFLICT(day) DO UPDATE SET ${tier} = ${tier} + 1
    `).bind(date),
  ])
  return reservation.results.length > 0
}
