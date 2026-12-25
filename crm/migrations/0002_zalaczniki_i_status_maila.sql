-- Nazwy zalacznikow (JSON, same nazwy - plikow nie przechowujemy) i status maila z powiadomieniem:
-- 1 = wyslany, 0 = niewyslany, NULL = nie dotyczy (zgloszenia z /api/lead i sprzed tej zmiany).
ALTER TABLE leads ADD COLUMN attachment_names TEXT;
ALTER TABLE leads ADD COLUMN email_sent INTEGER;
