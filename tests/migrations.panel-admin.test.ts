import {
  MIGRATIONS,
  MOVIMIENTO_LOTE_CHECK_SQL,
  ORDEN_REVISION_RESUELTA_CHECK_SQL,
  PAGO_REVISION_RESUELTA_CHECK_SQL,
  SCHEMA_VERSION_ACTUAL,
  SCHEMA_VERSIONS_SQL,
} from "../src/database/migrations";
import { RESET_SQL, SCHEMA_SQL } from "../src/database/init";

describe("migración 15: panel admin", () => {
  const m15 = MIGRATIONS.find((m) => m.version === 15)!;

  it("es la versión actual y queda registrada", () => {
    expect(m15.nombre).toBe("panel_admin");
    expect(SCHEMA_VERSION_ACTUAL).toBe(15);
    expect(SCHEMA_VERSIONS_SQL).toContain("(15, 'panel_admin')");
  });

  it("agrega columnas y tabla de forma idempotente", () => {
    for (const fragmento of [
      "ADD COLUMN IF NOT EXISTS creado_por_admin_id UUID NULL REFERENCES usuarios(id)",
      "CREATE TABLE IF NOT EXISTS payout_lotes",
      "CONSTRAINT uq_payout_lote_referencia UNIQUE (referencia)",
      "ADD COLUMN IF NOT EXISTS payout_lote_id UUID NULL REFERENCES payout_lotes(id)",
      "ADD COLUMN IF NOT EXISTS revision_resuelta_por UUID NULL REFERENCES usuarios(id)",
      "ADD COLUMN IF NOT EXISTS revision_resuelta_en TIMESTAMPTZ NULL",
      "ADD COLUMN IF NOT EXISTS revision_nota TEXT NULL",
      "CREATE INDEX IF NOT EXISTS idx_compras_fecha ON compras (fecha DESC, id DESC)",
    ]) {
      expect(m15.sql).toContain(fragmento);
    }
    // payout_lotes antes de la FK de movimientos.
    expect(m15.sql.indexOf("CREATE TABLE IF NOT EXISTS payout_lotes")).toBeLessThan(
      m15.sql.indexOf("payout_lote_id UUID"),
    );
  });

  it.each([
    ["pagos", "chk_pago_revision_resuelta", PAGO_REVISION_RESUELTA_CHECK_SQL],
    ["ordenes_fabricacion", "chk_orden_revision_resuelta", ORDEN_REVISION_RESUELTA_CHECK_SQL],
    ["movimientos", "chk_movimiento_lote", MOVIMIENTO_LOTE_CHECK_SQL],
  ])("%s.%s: NOT VALID + VALIDATE en la migración y el mismo CHECK en init", (tabla, nombre, expr) => {
    expect(m15.sql).toMatch(
      new RegExp(`conname = '${nombre}' AND conrelid = '${tabla}'::regclass`),
    );
    expect(m15.sql).toContain(
      `ALTER TABLE ${tabla} ADD CONSTRAINT ${nombre} CHECK (${expr}) NOT VALID;`,
    );
    expect(m15.sql).toContain(`ALTER TABLE ${tabla} VALIDATE CONSTRAINT ${nombre};`);
    expect(SCHEMA_SQL).toContain(`CONSTRAINT ${nombre} CHECK (${expr})`);
  });

  it("la resolución exige quién y nota", () => {
    expect(PAGO_REVISION_RESUELTA_CHECK_SQL).toBe(
      "revision_resuelta_en IS NULL OR (revision_admin AND revision_resuelta_por IS NOT NULL AND revision_nota IS NOT NULL)",
    );
  });

  it("init.ts: payout_lotes antes de movimientos, columnas nuevas y reset", () => {
    expect(SCHEMA_SQL.indexOf("CREATE TABLE IF NOT EXISTS payout_lotes")).toBeLessThan(
      SCHEMA_SQL.indexOf("CREATE TABLE movimientos"),
    );
    expect(SCHEMA_SQL).toContain("payout_lote_id UUID NULL REFERENCES payout_lotes(id)");
    expect(SCHEMA_SQL).toContain("creado_por_admin_id UUID NULL REFERENCES usuarios(id)");
    expect(SCHEMA_SQL).toContain("idx_compras_fecha");
    expect(RESET_SQL).toContain("DROP TABLE IF EXISTS payout_lotes CASCADE;");
  });

  it("no altera migraciones ya aplicadas", () => {
    for (const m of MIGRATIONS.filter((x) => x.version < 15)) {
      expect(m.sql).not.toContain("payout_lote");
      expect(m.sql).not.toContain("revision_resuelta");
    }
  });
});
