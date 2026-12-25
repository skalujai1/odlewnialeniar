/**
 * Wspolny zapis zgloszen do bazy D1 (tabela leads), uzywany przez:
 *  - ingest() w worker.js (POST /api/lead - Make albo stare integracje, token Bearer)
 *  - contact() w contact.js (POST /api/contact - formularz strony wprost z przegladarki)
 */

export const LIMITS = { name: 120, email: 160, phone: 40, company: 160, service: 60, message: 5000, termin: 120, marketing_text: 300, note: 2000 };

export const clip = (v, n) => String(v ?? "").trim().slice(0, n);

/**
 * Wstawia zgloszenie (INSERT OR IGNORE - duplikat wedlug (email, sent_at) jest cicho pomijany).
 * fields: { name, email, phone, company, service, message, termin, sentAt, marketing, marketingText }
 * email powinien byc juz zwalidowany i znormalizowany (lowercase) przez wywolujacego.
 * Zwraca { created, id }.
 */
export async function saveLead(env, fields) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const marketing = fields.marketing ? 1 : 0;
  const result = await env.DB.prepare(
    `INSERT OR IGNORE INTO leads
       (id, created_at, sent_at, name, email, phone, company, service, message, termin, marketing, marketing_text, status, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'nowy', ?2)`
  )
    .bind(
      id,
      now,
      clip(fields.sentAt, 40) || null,
      clip(fields.name, LIMITS.name),
      clip(fields.email, LIMITS.email),
      clip(fields.phone, LIMITS.phone),
      clip(fields.company, LIMITS.company),
      clip(fields.service, LIMITS.service),
      clip(fields.message, LIMITS.message),
      clip(fields.termin, LIMITS.termin),
      marketing,
      marketing ? clip(fields.marketingText, LIMITS.marketing_text) : null
    )
    .run();

  return { created: result.meta.changes > 0, id };
}
