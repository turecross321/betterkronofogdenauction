import { nextMailDay, takeMailBudget } from '../mail/budget'
import { sendAccountMail } from '../mail/accountMail'
import { currentPrice } from '../api/filters'
import { configuredMailer, invited, publicOrigin, type Account, type Env } from '../environment'
import { lotMail, notificationLease, type MailLot } from './lotMail'
import { nextAttemptSql } from './mailRetry'

interface Reminder extends MailLot {
  kind: 'end' | 'max'
  key: string
  version: number
  max_price: number | null
}

function eligible(db: D1Database, user: number, now: number, keys: string | null = null) {
  return db.prepare(`
    WITH current AS MATERIALIZED (
      SELECT i.id, i.title, i.ends_at, i.bid, ${currentPrice} AS price, f.max_price, f.max_revision,
        f.max_wait_for_crossing, u.favorite_end_minutes
      FROM favorites f JOIN items i ON i.id = f.item_id JOIN users u ON u.id = f.user_id
      WHERE f.user_id = ?1 AND f.removed = 0 AND i.status = 'active' AND i.title IS NOT NULL
        AND (i.ends_at IS NULL OR i.ends_at > ?2)
    ), possible AS (
      SELECT *, 'end' AS kind, 'favorite:end:' || id AS key, ends_at AS version
      FROM current WHERE ends_at <= ?2 + favorite_end_minutes * 60000
      UNION ALL
      SELECT *, 'max', 'favorite:max:' || id || ':' || max_revision, max_price
      FROM current WHERE max_wait_for_crossing = 0 AND bid > max_price
    )
    SELECT p.* FROM possible p
    LEFT JOIN favorite_outbox o ON o.user_id = ?1 AND o.notification_key = p.key AND o.version = p.version
    WHERE (o.due_at IS NULL OR o.due_at <= ?2)
      AND (?3 IS NULL OR p.key IN (SELECT value FROM json_each(?3)))
      AND NOT EXISTS (SELECT 1 FROM sent_notifications WHERE user_id = ?1 AND notification_key = p.key)
    ORDER BY COALESCE(p.ends_at, 9007199254740991), p.id, p.kind LIMIT 16
  `).bind(user, now, keys).all<Reminder>()
}

const reminderKeys = (rows: Reminder[]) => JSON.stringify(rows.map(row => row.key))

export async function runFavoriteAlerts(env: Env, clock = Date.now, mailer = configuredMailer(env)) {
  const origin = publicOrigin(env)
  if (!origin || !mailer) return
  const db = env.DB
  await notificationLease(db, 'favorites', clock(), async () => {
    const { results: recipients } = await db.prepare(`
      SELECT id, email, language FROM users u WHERE u.mail_opt_out = 0 AND EXISTS (
        SELECT 1 FROM favorites f JOIN items i ON i.id = f.item_id
        WHERE f.user_id = u.id AND f.removed = 0 AND i.status = 'active'
      ) ORDER BY favorite_scanned_at, id LIMIT 2
    `).all<Account>()
    for (const user of recipients) {
      const now = clock()
      await db.prepare('UPDATE users SET favorite_scanned_at = ? WHERE id = ?').bind(now, user.id).run()
      if (!invited(env, user.email)) continue
      const initial = (await eligible(db, user.id, now)).results
      if (!initial.length) continue
      const schedule = (rows: Reminder[], at: number) => db.prepare(`
        INSERT INTO favorite_outbox(user_id, notification_key, version, due_at)
        SELECT ?1, json_extract(value, '$[0]'), json_extract(value, '$[1]'), ?2 FROM json_each(?3)
        WHERE true ON CONFLICT(user_id, notification_key) DO UPDATE SET due_at = excluded.due_at,
          attempts = CASE WHEN version = excluded.version THEN attempts ELSE 0 END, version = excluded.version
      `).bind(user.id, at, JSON.stringify(rows.map(row => [row.key, row.version])))
      if (!(await takeMailBudget(db, user.id, now, 'favorite'))) {
        await schedule(initial, nextMailDay(now)).run()
        continue
      }
      const checkedAt = clock()
      const { results: checked } = await eligible(db, user.id, checkedAt, reminderKeys(initial))
      if (!checked.length) continue
      const { sv, money, lines } = lotMail(origin, user.language)
      const grouped = new Map<number, Reminder[]>()
      for (const row of checked) {
        const group = grouped.get(row.id) ?? []
        group.push(row)
        grouped.set(row.id, group)
      }
      const body = [...grouped.values()].map(rows => lines(rows[0], rows.map(row => row.kind === 'end'
        ? (sv ? 'Din favorit slutar snart' : 'Your favourite ends soon')
        : (sv ? 'Budet har passerat ditt maxpris ' : 'The bid passed your maximum of ') + money(row.max_price!)))).join('\n\n')
      const keys = reminderKeys(checked)
      try {
        if (!await sendAccountMail(db, user.id, origin, mailer,
          { to: user.email, subject: sv ? 'Dina favoritauktioner' : 'Your favourite auctions', body }, user.language)) continue
      } catch {
        console.error('Favourite email could not be sent')
        await db.batch([
          schedule(checked, checkedAt),
          db.prepare(`UPDATE favorite_outbox SET due_at = ${nextAttemptSql}, attempts = attempts + 1
            WHERE user_id = ? AND notification_key IN (SELECT value FROM json_each(?))`).bind(checkedAt, user.id, keys),
        ])
        continue
      }
      await db.batch([
        db.prepare('INSERT OR IGNORE INTO sent_notifications SELECT ?, value, ? FROM json_each(?)').bind(user.id, checkedAt, keys),
        db.prepare('DELETE FROM favorite_outbox WHERE user_id = ? AND notification_key IN (SELECT value FROM json_each(?))')
          .bind(user.id, keys),
      ])
    }
  })
}
