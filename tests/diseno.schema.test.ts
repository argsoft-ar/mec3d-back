import {
  createProductSchema,
  partialUpdateProductSchema,
  listProductsSchema,
  disenadorIdParamSchema,
  nombreDisenadorParamSchema,
  MAX_PRINT_HOURS,
  MAX_PRECIO_BASE,
  MAX_PESO_GRAMOS,
} from "../src/schemas/diseno.schema";

const UUID = "3f2b8f0e-6c1a-4b7e-9d52-0a1b2c3d4e5f";

describe("listProductsSchema: q", () => {
  const parse = (q: string) => listProductsSchema.safeParse({ query: { q } });

  it.each(["", "   ", "\t"])("vacío o solo espacios (%j) equivale a ausente", (q) => {
    const r = parse(q);
    expect(r.success).toBe(true);
    expect(r.data?.query.q).toBeUndefined();
  });

  it.each(["a", " a ", "ñ", "😀", "\uFF05"])(
    "rechaza %j: menos de 2 caracteres tras normalizar y recortar",
    (q) => {
      const r = parse(q);
      expect(r.success).toBe(false);
      expect(r.error?.issues[0].path.join(".")).toBe("query.q");
      expect(r.error?.issues[0].message).toBe("q debe tener al menos 2 caracteres");
    },
  );

  it("acepta 2 caracteres y recorta", () => {
    const r = parse("  ab ");
    expect(r.success).toBe(true);
    expect(r.data?.query.q).toBe("ab");
  });

  it("aplica NFKC: las variantes de compatibilidad de los comodines pasan a ASCII (no se escapan acá)", () => {
    const r = parse("\uFF05\uFF3F\uFF3C\uFE6A\uFE68 ＡＢ");
    expect(r.success).toBe(true);
    expect(r.data?.query.q).toBe("%_\\%\\ AB");
  });

  it("NFKC + trim antes de medir: espacio ideográfico se recorta", () => {
    expect(parse("\u3000a\u3000").success).toBe(false);
    expect(parse("\u3000ab\u3000").data?.query.q).toBe("ab");
  });

  it("máximo 100 caracteres, medido después de normalizar", () => {
    expect(parse("a".repeat(100)).success).toBe(true);
    expect(parse("a".repeat(101)).success).toBe(false);
    // U+FDFA se expande a 18 caracteres con NFKC.
    const expandido = parse("\uFDFA".repeat(6));
    expect(expandido.success).toBe(false);
    expect(expandido.error?.issues[0].path.join(".")).toBe("query.q");
  });

  it("rechaza q repetido (array)", () => {
    const r = listProductsSchema.safeParse({ query: { q: ["ab", "cd"] } });
    expect(r.success).toBe(false);
  });
});

describe("listProductsSchema: disenadorId", () => {
  const q = (query: Record<string, string>) =>
    listProductsSchema.safeParse({ query });

  it("es opcional; vacío o solo espacios equivale a ausente", () => {
    const casos: Record<string, string>[] = [
      {},
      { disenadorId: "" },
      { disenadorId: "   " },
    ];
    for (const query of casos) {
      const r = q(query);
      expect(r.success).toBe(true);
      expect(r.data?.query.disenadorId).toBeUndefined();
    }
  });

  it("acepta un UUID (recortado) y se combina con otros filtros", () => {
    const r = q({ disenadorId: ` ${UUID} `, categoria: "Autos", ratingMin: "4" });
    expect(r.success).toBe(true);
    expect(r.data?.query).toMatchObject({
      disenadorId: UUID,
      categoria: "Autos",
      ratingMin: 4,
      sortBy: "recientes",
    });
  });

  it.each(["123", "no-es-uuid", "' OR 1=1 --", `${UUID}x`])(
    "rechaza disenadorId %s",
    (disenadorId) => {
      const r = q({ disenadorId });
      expect(r.success).toBe(false);
      expect(r.error?.issues[0].path.join(".")).toBe("query.disenadorId");
    },
  );
});

describe("disenadorIdParamSchema", () => {
  it("acepta un UUID y rechaza otro valor", () => {
    expect(
      disenadorIdParamSchema.safeParse({ params: { disenadorId: UUID } })
        .success,
    ).toBe(true);
    expect(
      disenadorIdParamSchema.safeParse({ params: { disenadorId: "abc" } })
        .success,
    ).toBe(false);
  });
});

describe("nombreDisenadorParamSchema", () => {
  const p = (nombre: string) =>
    nombreDisenadorParamSchema.safeParse({ params: { nombre } });

  it("recorta y conserva mayúsculas (la comparación es case-insensitive en SQL)", () => {
    expect(p("  Ana_3D ").data?.params.nombre).toBe("Ana_3D");
  });

  it("acepta hasta 30 caracteres", () => {
    expect(p("a".repeat(30)).success).toBe(true);
  });

  it.each([
    ["vacío", ""],
    ["solo espacios", "   "],
    ["más de 30", "a".repeat(31)],
  ])("rechaza %s", (_n, nombre) => {
    expect(p(nombre).success).toBe(false);
  });
});

const validBody = {
  titulo: "Engranaje",
  archivoUrl: "https://cdn.test.example/mec3d/modelos/a.stl",
  precioBase: 1500.5,
  pesoGramos: 120,
  tecnologia: "Impresión 3D",
  materiales: ["PLA", "PETG"],
  especificaciones: {
    dimensiones: "10x10x10mm",
    dificultad: "Básico",
    tiempoImpresion: 4,
    soportes: "No necesarios",
    configuracion: { layer: "0.2mm", infill: "20%" },
  },
};

const parse = (body: unknown) => createProductSchema.safeParse({ body });

const ORIGINAL_ENV = { ...process.env };
beforeAll(() => {
  process.env.R2_PUBLIC_URL = "https://cdn.test.example";
  process.env.NODE_ENV = "test";
});
afterAll(() => {
  process.env = ORIGINAL_ENV;
});

describe("createProductSchema", () => {
  it("acepta un diseño válido", () => {
    expect(parse(validBody).success).toBe(true);
  });

  it.each([
    ["materiales vacío", { materiales: [] }],
    ["materiales duplicados", { materiales: ["PLA", "pla"] }],
    ["sin tecnologia", { tecnologia: undefined }],
    ["precio sobre el máximo", { precioBase: MAX_PRECIO_BASE + 1 }],
    ["precio con 3 decimales", { precioBase: 10.123 }],
  ])("rechaza %s", (_name, override) => {
    expect(parse({ ...validBody, ...override }).success).toBe(false);
  });

  it.each([
    ["string", "4h"],
    ["cero", 0],
    ["decimal", 1.5],
    ["sobre el máximo", MAX_PRINT_HOURS + 1],
  ])("rechaza tiempoImpresion %s", (_name, value) => {
    const body = {
      ...validBody,
      especificaciones: {
        ...validBody.especificaciones,
        tiempoImpresion: value,
      },
    };
    expect(parse(body).success).toBe(false);
  });

  it("acepta tiempoImpresion en el límite máximo", () => {
    const body = {
      ...validBody,
      especificaciones: {
        ...validBody.especificaciones,
        tiempoImpresion: MAX_PRINT_HOURS,
      },
    };
    expect(parse(body).success).toBe(true);
  });

  it("exige pesoGramos", () => {
    const { pesoGramos, ...sinPeso } = validBody;
    const result = parse(sinPeso);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.path.join("."))).toContain(
      "body.pesoGramos",
    );
  });

  it.each([
    ["decimal", 10.5],
    ["negativo", -5],
    ["cero", 0],
    ["string", "120"],
    ["sobre el máximo", MAX_PESO_GRAMOS + 1],
  ])("rechaza pesoGramos %s", (_name, pesoGramos) => {
    expect(parse({ ...validBody, pesoGramos }).success).toBe(false);
  });

  it("acepta pesoGramos en el límite máximo", () => {
    expect(parse({ ...validBody, pesoGramos: MAX_PESO_GRAMOS }).success).toBe(
      true,
    );
  });
});

describe("createProductSchema - planos técnicos", () => {
  const plano = {
    titulo: "Plano de engranaje",
    archivoUrl: "https://cdn.test.example/mec3d/modelos/a.pdf",
    precioBase: 500,
    pesoGramos: 10,
    categoria: "Planos técnicos",
    formato: "PDF",
  };

  it("acepta un plano sin tecnologia, materiales ni especificaciones", () => {
    expect(parse(plano).success).toBe(true);
  });

  it.each(["PDF", "DWG", "DXF"])("acepta formato %s", (formato) => {
    const archivoUrl = `https://cdn.test.example/mec3d/modelos/a.${formato.toLowerCase()}`;
    expect(parse({ ...plano, formato, archivoUrl }).success).toBe(true);
  });

  it.each([
    ["sin formato", { formato: undefined }],
    ["formato STL", { formato: "STL" }],
    ["formato en minúsculas", { formato: "pdf" }],
    ["materiales sin tecnologia", { materiales: ["PLA"] }],
  ])("rechaza plano %s", (_name, override) => {
    expect(parse({ ...plano, ...override }).success).toBe(false);
  });

  it("sigue exigiendo tecnologia y materiales en otras categorías", () => {
    const { tecnologia, materiales, ...sinCatalogo } = validBody;
    expect(parse({ ...sinCatalogo, categoria: "Autos" }).success).toBe(false);
    expect(parse({ ...validBody, categoria: "Autos" }).success).toBe(true);
  });

  it.each([
    [
      "extensión que no es de plano",
      { archivoUrl: "https://cdn.test.example/mec3d/modelos/a.stl" },
    ],
    ["extensión distinta del formato", { formato: "DWG" }],
    [
      "sin extensión",
      { archivoUrl: "https://cdn.test.example/mec3d/modelos/a" },
    ],
  ])("rechaza plano con %s", (_name, override) => {
    expect(parse({ ...plano, ...override }).success).toBe(false);
  });

  it("deriva la extensión ignorando query string y mayúsculas", () => {
    const archivoUrl = "https://cdn.test.example/mec3d/modelos/a.PDF?x=1.stl";
    expect(parse({ ...plano, archivoUrl }).success).toBe(true);
  });

  it.each(["pdf", "dwg", "dxf"])(
    "rechaza un archivo .%s fuera de la categoría Planos técnicos",
    (ext) => {
      const archivoUrl = `https://cdn.test.example/mec3d/modelos/a.${ext}`;
      expect(parse({ ...validBody, archivoUrl }).success).toBe(false);
      expect(
        parse({ ...validBody, archivoUrl, categoria: "Autos" }).success,
      ).toBe(false);
    },
  );
});

describe("partialUpdateProductSchema", () => {
  it("permite omitir tecnologia y materiales", () => {
    const result = partialUpdateProductSchema.safeParse({
      body: { titulo: "Nuevo título" },
    });
    expect(result.success).toBe(true);
  });

  it("valida materiales cuando se envían", () => {
    const result = partialUpdateProductSchema.safeParse({
      body: { materiales: [] },
    });
    expect(result.success).toBe(false);
  });

  it("pesoGramos es opcional pero se valida si viene", () => {
    const p = (body: unknown) =>
      partialUpdateProductSchema.safeParse({ body }).success;
    expect(p({ titulo: "Otro título" })).toBe(true);
    expect(p({ pesoGramos: 250 })).toBe(true);
    expect(p({ pesoGramos: 2.5 })).toBe(false);
    expect(p({ pesoGramos: -1 })).toBe(false);
  });
});
