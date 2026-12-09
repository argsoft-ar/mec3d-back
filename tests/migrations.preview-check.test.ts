import {
  MIGRATIONS,
  PREVIEW_URL_CHECK_SQL,
  SCHEMA_VERSION_ACTUAL,
  SCHEMA_VERSIONS_SQL,
} from "../src/database/migrations";
import { SCHEMA_SQL } from "../src/database/init";
import { PREVIEW_KEY_REGEX } from "../src/services/archivo.service";

describe("migración 7: CHECK de preview_url", () => {
  const m7 = MIGRATIONS.find((m) => m.version === 7);

  it("no toca las versiones 1-6 ya aplicadas", () => {
    expect(MIGRATIONS.map((m) => m.version)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
    ]);
    expect(MIGRATIONS[5].sql).toBe(
      "ALTER TABLE disenos ADD COLUMN IF NOT EXISTS preview_url TEXT NULL;",
    );
  });

  it("es idempotente y no falla con datos existentes (anula inválidos, NOT VALID + VALIDATE)", () => {
    const sql = m7!.sql;
    expect(sql).toMatch(/UPDATE disenos SET preview_url = NULL/);
    expect(sql).toMatch(/IF NOT EXISTS \(\s*SELECT 1 FROM pg_constraint/);
    expect(sql).toMatch(/NOT VALID/);
    expect(sql).toMatch(/VALIDATE CONSTRAINT chk_diseno_preview_key/);
  });

  it("init.ts crea la misma restricción para bases nuevas", () => {
    expect(SCHEMA_SQL).toContain("chk_diseno_preview_key");
    expect(SCHEMA_SQL).toContain(PREVIEW_URL_CHECK_SQL);
  });

  it("el patrón SQL es el mismo que PREVIEW_KEY_REGEX", () => {
    const patron = /'(\^previews[^']*\$)'/.exec(PREVIEW_URL_CHECK_SQL)![1];
    expect(new RegExp(patron).source).toBe(PREVIEW_KEY_REGEX.source);
  });
});

describe("migración 13: búsqueda sin tildes (unaccent)", () => {
  const m13 = MIGRATIONS.find((m) => m.version === 13)!;
  const m11 = MIGRATIONS.find((m) => m.version === 11)!;
  const pos = (sql: string, fragmento: string) => {
    const i = sql.indexOf(fragmento);
    expect(i).toBeGreaterThanOrEqual(0);
    return i;
  };

  it("crea unaccent y el wrapper IMMUTABLE PARALLEL SAFE STRICT con diccionario fijo", () => {
    expect(m13.nombre).toBe("disenos_busqueda_unaccent");
    expect(m13.sql).toContain("CREATE EXTENSION IF NOT EXISTS unaccent;");
    expect(m13.sql).toMatch(
      /CREATE OR REPLACE FUNCTION public\.f_unaccent\(text\) RETURNS text\s+LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT/,
    );
    expect(m13.sql).toContain(
      "SELECT public.unaccent('public.unaccent'::regdictionary, $1)",
    );
  });

  it("reemplaza los trigramas de v11 por índices sobre lower(f_unaccent(col)), parciales", () => {
    expect(m13.sql).toContain("DROP INDEX IF EXISTS idx_disenos_titulo_trgm;");
    expect(m13.sql).toContain(
      "DROP INDEX IF EXISTS idx_disenos_descripcion_trgm;",
    );
    for (const col of ["titulo", "descripcion"]) {
      expect(m13.sql).toContain(
        `ON disenos USING gin (lower(public.f_unaccent(${col})) gin_trgm_ops) WHERE eliminado_en IS NULL;`,
      );
    }
  });

  it("orden válido: extensiones -> función -> índices", () => {
    for (const sql of [m13.sql, SCHEMA_SQL]) {
      const trgm = pos(sql, "CREATE EXTENSION IF NOT EXISTS pg_trgm;");
      const unaccent = pos(sql, "CREATE EXTENSION IF NOT EXISTS unaccent;");
      const fn = pos(sql, "FUNCTION public.f_unaccent(text)");
      const idx = pos(sql, "idx_disenos_titulo_unaccent_trgm");
      expect(Math.max(trgm, unaccent)).toBeLessThan(fn);
      expect(fn).toBeLessThan(idx);
    }
    expect(pos(SCHEMA_SQL, "CREATE TABLE disenos")).toBeLessThan(
      pos(SCHEMA_SQL, "idx_disenos_titulo_unaccent_trgm"),
    );
  });

  it("init.ts no crea los índices de trigramas reemplazados y la v11 queda congelada", () => {
    expect(SCHEMA_SQL).not.toContain("idx_disenos_titulo_trgm");
    expect(SCHEMA_SQL).not.toContain("idx_disenos_descripcion_trgm");
    expect(SCHEMA_SQL).toContain("idx_disenos_descripcion_unaccent_trgm");
    expect(m11.sql).toContain("idx_disenos_titulo_trgm");
    expect(m11.sql).not.toContain("f_unaccent");
  });
});

describe("migración 14: índice parcial de diseños activos por diseñador", () => {
  const m14 = MIGRATIONS.find((m) => m.version === 14)!;
  const DDL =
    "CREATE INDEX IF NOT EXISTS idx_disenos_activos_disenador\n    ON disenos (disenador_id, creado_en DESC, id DESC) WHERE eliminado_en IS NULL;";

  it("crea el índice parcial (idempotente) y queda registrada", () => {
    expect(m14.nombre).toBe("disenos_activos_por_disenador");
    expect(m14.sql).toContain(DDL);
    expect(SCHEMA_VERSION_ACTUAL).toBeGreaterThanOrEqual(14);
    expect(SCHEMA_VERSIONS_SQL).toContain(
      "(14, 'disenos_activos_por_disenador')",
    );
  });

  it("init.ts lo crea para bases nuevas, después de CREATE TABLE disenos", () => {
    expect(SCHEMA_SQL).toContain(DDL);
    expect(SCHEMA_SQL.indexOf("CREATE TABLE disenos")).toBeLessThan(
      SCHEMA_SQL.indexOf("idx_disenos_activos_disenador"),
    );
  });

  it("no altera migraciones ya aplicadas (v11 no incluye el índice nuevo)", () => {
    for (const m of MIGRATIONS.filter((x) => x.version < 14)) {
      expect(m.sql).not.toContain("idx_disenos_activos_disenador");
    }
  });
});
