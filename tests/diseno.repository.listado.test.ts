const mockQuery = jest.fn();
jest.mock("../src/config/db.config", () => ({
  __esModule: true,
  default: { query: (...args: unknown[]) => mockQuery(...args) },
}));

import {
  disenoRepository,
  ORDEN_LISTADO,
} from "../src/repositories/diseno.repository";
import type { ProductSortBy } from "../src/interfaces/product.interface";

const DESIGNER = "3f2b8f0e-6c1a-4b7e-9d52-0a1b2c3d4e5f";

beforeEach(() => mockQuery.mockReset());

const llamada = (i = 0) =>
  mockQuery.mock.calls[i] as unknown as [string, unknown[]];

// Patrón esperado sobre $1: normaliza (lower(public.f_unaccent)) y RECIÉN DESPUÉS escapa \, % y _.
// Literales E'...' (independientes de standard_conforming_strings).
const PATRON_1 = String.raw`('%' || replace(replace(replace(lower(public.f_unaccent($1)), E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%')`;
const CONDICION_Q_1 =
  `(lower(public.f_unaccent(d.titulo)) LIKE ${PATRON_1} ESCAPE E'\\\\'` +
  ` OR lower(public.f_unaccent(d.descripcion)) LIKE ${PATRON_1} ESCAPE E'\\\\')`;

// Decodifica un literal SQL simple: E'..' (escapes con \) o '..' (estándar).
const literalSql = (lit: string): string =>
  lit.startsWith("E'")
    ? lit.slice(2, -1).replace(/\\(.)/g, "$1")
    : lit.slice(1, -1).replace(/''/g, "'");

// Simula lo que hace public.unaccent con las variantes de compatibilidad de los comodines.
const UNACCENT_SIM: Record<string, string> = {
  "\uFF05": "%", "\uFE6A": "%", "\uFF3F": "_",
  "\uFF3C": "\\", "\uFE68": "\\", "\u2216": "\\",
};
const unaccentSim = (s: string) =>
  s.replace(/[\uFF05\uFE6A\uFF3F\uFF3C\uFE68\u2216]/g, (c) => UNACCENT_SIM[c]);

// LIKE ... ESCAPE '\' de Postgres traducido a RegExp.
const likeMatch = (patron: string, texto: string): boolean => {
  let re = "";
  for (let i = 0; i < patron.length; i++) {
    const c = patron[i];
    if (c === "\\") re += patron[++i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    else if (c === "%") re += "[\\s\\S]*";
    else if (c === "_") re += "[\\s\\S]";
    else re += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`).test(texto);
};

// Aplica al término los replace(...) del SQL generado, en el orden en que los evalúa Postgres.
const patronDesdeSql = (sql: string, termino: string): string => {
  const pares = [
    ...sql.matchAll(/, (E?'(?:[^']|'')*'), (E?'(?:[^']|'')*')\)/g),
  ].slice(0, 3);
  expect(pares.map((m) => [literalSql(m[1]), literalSql(m[2])])).toEqual([
    ["\\", "\\\\"],
    ["%", "\\%"],
    ["_", "\\_"],
  ]);
  let v = unaccentSim(termino).toLowerCase();
  for (const [, desde, hacia] of pares) {
    v = v.split(literalSql(desde)).join(literalSql(hacia));
  }
  return `%${v}%`;
};

describe("búsqueda q: escape de comodines después de normalizar", () => {
  const sqlDe = async (q: string) => {
    mockQuery.mockResolvedValue({ rows: [] });
    await disenoRepository.getAllProductsPaginated(
      { q, sortBy: "recientes" },
      12,
      0,
    );
    return llamada();
  };

  it("pasa el término crudo (sin pre-escapar) y escapa en SQL tras lower(public.f_unaccent())", async () => {
    const q = "50%_off\\x ％＿＼";
    const [sql, params] = await sqlDe(q);
    expect(params[0]).toBe(q);
    expect(params[0]).not.toContain("\\%");
    expect(sql).toContain(CONDICION_Q_1);
    // Mismo parámetro para título y descripción.
    expect(sql.match(/\$1\b/g)).toHaveLength(2);
  });

  it("todas las llamadas a f_unaccent están calificadas con public. (coinciden con los índices)", async () => {
    const [sql] = await sqlDe("eje");
    expect(sql).toContain("lower(public.f_unaccent(d.titulo))");
    expect(sql).toContain("lower(public.f_unaccent(d.descripcion))");
    expect(sql).not.toMatch(/(?<!public\.)f_unaccent\(/);
  });

  it.each([
    ["\uFF05", "%"],
    ["\uFE6A", "%"],
    ["\uFF3F", "_"],
    ["\uFF3C", "\\"],
    ["\uFE68", "\\"],
    ["\u2216", "\\"],
  ])(
    "la variante %s (unaccent -> %s) se busca literal, no como comodín",
    async (variante, ascii) => {
      const [sql] = await sqlDe(`a${variante}b`);
      const patron = patronDesdeSql(sql, `a${variante}b`);
      expect(likeMatch(patron, `xx a${ascii}b yy`)).toBe(true);
      expect(likeMatch(patron, "xx aZb yy")).toBe(false);
      expect(likeMatch(patron, "xx ab yy")).toBe(false);
    },
  );

  it("escapa \\ antes que % y _ (sin doble escape)", async () => {
    const [sql] = await sqlDe("\\%_");
    const patron = patronDesdeSql(sql, "\\%_");
    expect(patron).toBe("%\\\\\\%\\_%");
    expect(likeMatch(patron, "pre \\%_ post")).toBe(true);
    expect(likeMatch(patron, "pre \\x_ post")).toBe(false);
  });
});

describe("disenoRepository.getAllProductsPaginated", () => {
  it("sin filtros: solo activos, orden recientes con desempate por id, total por COUNT(*) OVER()", async () => {
    mockQuery.mockResolvedValue({
      rows: [{ id: "a", total_count: "42" }],
    });
    const res = await disenoRepository.getAllProductsPaginated(
      { sortBy: "recientes" },
      12,
      0,
    );

    expect(mockQuery).toHaveBeenCalledTimes(1);
    const [sql, params] = llamada();
    expect(sql).toMatch(/COUNT\(\*\) OVER\(\)/);
    expect(sql).toMatch(/WHERE d\.eliminado_en IS NULL\s+ORDER BY/);
    expect(sql).toContain("ORDER BY d.creado_en DESC, d.id DESC");
    expect(sql).toMatch(/LIMIT \$1 OFFSET \$2/);
    expect(sql).not.toMatch(/archivo_url/);
    expect(params).toEqual([12, 0]);
    expect(res.total).toBe(42);
  });

  it("todos los filtros van parametrizados (nunca interpolados) y en orden", async () => {
    mockQuery.mockResolvedValue({ rows: [{ id: "a", total_count: 1 }] });
    const q = "50%_off'; DROP TABLE disenos; --";
    await disenoRepository.getAllProductsPaginated(
      {
        q,
        categoria: "Autos",
        precioMin: 10,
        precioMax: 99.99,
        ratingMin: 4,
        sortBy: "price_asc",
      },
      24,
      48,
    );

    const [sql, params] = llamada();
    expect(sql).not.toContain("DROP TABLE");
    expect(sql).not.toContain("Autos");
    expect(sql).toContain(CONDICION_Q_1);
    expect(sql).not.toMatch(/ILIKE/);
    expect(sql).toContain(
      "d.categoria_id = (SELECT id FROM categorias WHERE lower(nombre) = lower($2))",
    );
    expect(sql).toContain("d.precio_base >= $3::numeric");
    expect(sql).toContain("d.precio_base <= $4::numeric");
    expect(sql).toContain("d.rating >= $5::numeric");
    expect(sql).toMatch(/LIMIT \$6 OFFSET \$7/);
    expect(sql).toContain("ORDER BY d.precio_base ASC, d.id ASC");
    expect(params).toEqual([
      q,
      "Autos",
      10,
      99.99,
      4,
      24,
      48,
    ]);
  });

  it.each(Object.entries(ORDEN_LISTADO))(
    "sortBy %s usa su ORDER BY de la whitelist con desempate por id",
    async (sortBy, orden) => {
      mockQuery.mockResolvedValue({ rows: [] });
      await disenoRepository.getAllProductsPaginated(
        { sortBy: sortBy as ProductSortBy },
        12,
        0,
      );
      const [sql] = llamada();
      expect(orden).toMatch(/, d\.id (ASC|DESC)$/);
      expect(sql.split(`ORDER BY ${orden}`)).toHaveLength(3); // CTE + consulta externa
    },
  );

  it("un sortBy fuera de la whitelist cae a recientes y nunca se interpola", async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    await disenoRepository.getAllProductsPaginated(
      { sortBy: "d.id; DROP TABLE disenos" as ProductSortBy },
      12,
      0,
    );
    const [sql] = llamada();
    expect(sql).not.toContain("DROP TABLE");
    expect(sql).toContain(`ORDER BY ${ORDEN_LISTADO.recientes}`);
  });

  it("sortBy heredado del prototipo (toString) no se acepta", async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    await disenoRepository.getAllProductsPaginated(
      { sortBy: "toString" as ProductSortBy },
      12,
      0,
    );
    expect(llamada()[0]).toContain(`ORDER BY ${ORDEN_LISTADO.recientes}`);
  });

  it("primera página vacía: total 0 sin consulta extra", async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    const res = await disenoRepository.getAllProductsPaginated(
      { q: "nada", sortBy: "recientes" },
      12,
      0,
    );
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ rows: [], total: 0 });
  });

  it("página vacía más allá del final: cuenta aparte con los mismos filtros (sin limit/offset)", async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ total_count: "7" }] });
    const res = await disenoRepository.getAllProductsPaginated(
      { q: "eje", precioMin: 5, sortBy: "rating" },
      12,
      120,
    );

    expect(mockQuery).toHaveBeenCalledTimes(2);
    const [sql, params] = llamada(1);
    expect(sql).toMatch(/^SELECT COUNT\(\*\) AS total_count FROM disenos d WHERE/);
    expect(sql).toContain("d.eliminado_en IS NULL");
    expect(sql).toContain(CONDICION_Q_1);
    expect(sql).toContain("d.precio_base >= $2::numeric");
    expect(sql).not.toMatch(/LIMIT|OFFSET/);
    expect(params).toEqual(["eje", 5]);
    expect(res.total).toBe(7);
  });
});

describe("disenoRepository.getByDesigner (mis diseños)", () => {
  it("pagina por diseñador con desempate por id e incluye archivo_url", async () => {
    mockQuery.mockResolvedValue({
      rows: [{ id: "a", archivo_url: "x", total_count: "3" }],
    });
    const res = await disenoRepository.getByDesigner(DESIGNER, 12, 0);

    const [sql, params] = llamada();
    expect(sql).toMatch(/COUNT\(\*\) OVER\(\) AS total_count/);
    expect(sql).toContain("d.archivo_url");
    expect(sql).toContain("d.disenador_id = $1 AND d.eliminado_en IS NULL");
    expect(sql).toContain(`ORDER BY ${ORDEN_LISTADO.recientes}`);
    expect(sql).toMatch(/LIMIT \$2 OFFSET \$3/);
    expect(params).toEqual([DESIGNER, 12, 0]);
    expect(res.total).toBe(3);
  });

  it("página vacía fuera de rango: cuenta aparte", async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ total_count: "3" }] });
    const res = await disenoRepository.getByDesigner(DESIGNER, 12, 24);
    expect(llamada(1)[1]).toEqual([DESIGNER]);
    expect(res).toEqual({ rows: [], total: 3 });
  });
});

describe("disenoRepository.getAllProductsPaginated: filtro disenadorId", () => {
  it("solo: parametrizado como uuid, también en el conteo aparte", async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ total_count: "2" }] });
    await disenoRepository.getAllProductsPaginated(
      { disenadorId: DESIGNER, sortBy: "recientes" },
      12,
      24,
    );
    const [sql, params] = llamada(0);
    expect(sql).toContain(
      "WHERE d.eliminado_en IS NULL AND d.disenador_id = $1::uuid",
    );
    expect(sql).not.toContain(DESIGNER);
    expect(sql).toMatch(/LIMIT \$2 OFFSET \$3/);
    expect(params).toEqual([DESIGNER, 12, 24]);
    const [sqlCount, paramsCount] = llamada(1);
    expect(sqlCount).toContain("d.disenador_id = $1::uuid");
    expect(paramsCount).toEqual([DESIGNER]);
  });

  it("combinado con el resto de los filtros mantiene el orden de parámetros", async () => {
    mockQuery.mockResolvedValue({ rows: [{ id: "a", total_count: 1 }] });
    await disenoRepository.getAllProductsPaginated(
      {
        q: "eje",
        categoria: "Autos",
        precioMin: 1,
        precioMax: 2,
        ratingMin: 3,
        disenadorId: DESIGNER,
        sortBy: "downloads",
      },
      10,
      0,
    );
    const [sql, params] = llamada();
    expect(sql).toContain("d.rating >= $5::numeric");
    expect(sql).toContain("d.disenador_id = $6::uuid");
    expect(sql).toMatch(/LIMIT \$7 OFFSET \$8/);
    expect(params).toEqual(["eje", "Autos", 1, 2, 3, DESIGNER, 10, 0]);
  });
});

describe("disenoRepository.getResumenDisenador", () => {
  const fila = {
    designer_id: DESIGNER,
    designer_name: "ana",
    designer_tagline: null,
    designer_zona_id: null,
    total_disenos: "2",
    total_descargas: "10",
    rating_promedio: "4.50",
  };

  it("por id: una sola consulta agregada sobre diseños activos, parametrizada", async () => {
    mockQuery.mockResolvedValue({ rows: [fila] });
    const res = await disenoRepository.getResumenDisenador({ id: DESIGNER });

    expect(mockQuery).toHaveBeenCalledTimes(1);
    const [sql, params] = llamada();
    expect(sql).toContain("COUNT(d.id) AS total_disenos");
    expect(sql).toContain(
      "COALESCE(SUM(COALESCE(d.descargas, 0)), 0) AS total_descargas",
    );
    expect(sql).toContain(
      "COALESCE(ROUND(AVG(COALESCE(d.rating, 0))::numeric, 2), 0) AS rating_promedio",
    );
    expect(sql).toMatch(
      /JOIN disenos d ON d\.disenador_id = u\.id AND d\.eliminado_en IS NULL/,
    );
    expect(sql).toContain("WHERE u.id = $1::uuid");
    expect(sql).toContain("GROUP BY u.id");
    expect(sql).toContain("u.username AS designer_name");
    // Nunca datos privados del usuario.
    expect(sql).not.toMatch(/email|password|telefono|direccion|cuenta_mercadopago/);
    expect(params).toEqual([DESIGNER]);
    expect(res).toEqual(fila);
  });

  it("por username: case-insensitive, parametrizado y determinista", async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    const nombre = "Ana'; DROP TABLE usuarios; --";
    const res = await disenoRepository.getResumenDisenador({
      username: nombre,
    });
    const [sql, params] = llamada();
    expect(sql).toContain("WHERE lower(u.username) = lower($1)");
    expect(sql).not.toContain("DROP TABLE");
    expect(sql).toContain("ORDER BY u.creado_en ASC, u.id ASC");
    expect(sql).toMatch(/LIMIT 1;/);
    expect(params).toEqual([nombre]);
    expect(res).toBeNull();
  });
});

describe("disenoRepository.getByIdWithDesigner", () => {
  it("lectura pública: sin archivo_url ni filtro de dueño", async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    await disenoRepository.getByIdWithDesigner("x");
    const [sql, params] = llamada();
    expect(sql).not.toContain("archivo_url");
    expect(sql).not.toContain("d.disenador_id = $2");
    expect(params).toEqual(["x"]);
  });

  it("con disenadorId: exige dueño y no eliminado, incluye archivo_url", async () => {
    mockQuery.mockResolvedValue({ rows: [{ id: "x" }] });
    const res = await disenoRepository.getByIdWithDesigner("x", {
      incluirArchivo: true,
      disenadorId: DESIGNER,
    });
    const [sql, params] = llamada();
    expect(sql).toContain("d.archivo_url");
    expect(sql).toMatch(
      /WHERE d\.id = \$1 AND d\.eliminado_en IS NULL AND d\.disenador_id = \$2;/,
    );
    expect(params).toEqual(["x", DESIGNER]);
    expect(res).toEqual({ id: "x" });
  });
});
