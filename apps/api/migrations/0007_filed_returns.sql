-- Belopp från NE-bilagor som faktiskt har lämnats in till Skatteverket, per
-- företag och beskattningsår (året då räkenskapsåret slutar). Används som förval
-- för nästa års R24 (underskott) och R40 (egenavgifter), i stället för appens
-- egen beräkning. Året behöver inte finnas som räkenskapsår i appen.
CREATE TABLE filed_returns (
  company_id  TEXT NOT NULL REFERENCES companies(id),
  tax_year    INTEGER NOT NULL,
  form        TEXT NOT NULL DEFAULT 'NE',
  r48         INTEGER,              -- underskott enligt inlämnad NE, hela kronor
  r43         INTEGER,              -- årets beräknade avdrag för egenavgifter
  updated_by  TEXT REFERENCES users(id),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (company_id, tax_year, form)
);
