process.env.JWT_SECRET ??= "test-jwt-secret-para-tests";

const mockGetByIdWithDesigner = jest.fn();
const mockGetAcceso = jest.fn();
const mockGetResumen = jest.fn();
const mockListado = jest.fn();
const mockGetByDesigner = jest.fn();
jest.mock("../src/repositories/diseno.repository", () => ({
  disenoRepository: {
    ...jest.requireActual("../src/repositories/diseno.repository")
      .disenoRepository,
    getByIdWithDesigner: (...args: unknown[]) =>
      mockGetByIdWithDesigner(...args),
    getAccesoArchivo: (...args: unknown[]) => mockGetAcceso(...args),
    getResumenDisenador: (...args: unknown[]) => mockGetResumen(...args),
    getAllProductsPaginated: (...args: unknown[]) => mockListado(...args),
    getByDesigner: (...args: unknown[]) => mockGetByDesigner(...args),
  },
}));

import request from "supertest";
import app from "../src/app";
import { sessionCookie } from "./helpers/session";

jest.setTimeout(30_000);

const ID = "4a2b8f0e-6c1a-4b7e-9d52-0a1b2c3d4e5f";

const filaPlano = {
  id: ID,
  titulo: "Plano",
  descripcion: null,
  imagen_url: null,
  rating: "0",
  review_count: "0",
  descargas: "0",
  precio_base: "100",
  peso_gramos: 35,
  formato: "PDF",
  especificaciones: null,
  designer_id: "3f2b8f0e-6c1a-4b7e-9d52-0a1b2c3d4e5f",
  designer_name: "Ana",
  designer_tagline: null,
  designer_zona_id: null,
  categoria_nombre: "Planos técnicos",
  tecnologia_nombre: null,
  materiales_nombres: null,
};

beforeEach(() => {
  mockGetByIdWithDesigner.mockReset();
  mockGetAcceso.mockReset();
  mockGetResumen.mockReset();
  mockListado.mockReset();
  mockGetByDesigner.mockReset();
});

const OWNER = "3f2b8f0e-6c1a-4b7e-9d52-0a1b2c3d4e5f";
const cookieDueno = () =>
  sessionCookie({
    id: OWNER,
    email: "ana@test.example",
    rolPrincipal: "disenador",
  });

const filaResumen = {
  designer_id: OWNER,
  designer_name: "ana_3d",
  designer_tagline: null,
  designer_zona_id: 6441,
  total_disenos: "3",
  total_descargas: "120",
  rating_promedio: "4.33",
};

describe("GET /api/v1/productos/mis-disenos/:id", () => {
  it("401 sin sesión (no cae en /:id ni en otra ruta)", async () => {
    const res = await request(app).get(`/api/v1/productos/mis-disenos/${ID}`);
    expect(res.status).toBe(401);
    expect(mockGetByIdWithDesigner).not.toHaveBeenCalled();
  });

  it("200 con archivoUrl, filtrando por dueño, sin cache compartido", async () => {
    mockGetByIdWithDesigner.mockResolvedValue({
      ...filaPlano,
      archivo_url: "https://cdn.test.example/mec3d/modelos/a.pdf",
    });
    const res = await request(app)
      .get(`/api/v1/productos/mis-disenos/${ID}`)
      .set("Cookie", cookieDueno());
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: ID,
      archivoUrl: "https://cdn.test.example/mec3d/modelos/a.pdf",
    });
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(mockGetByIdWithDesigner).toHaveBeenCalledWith(ID, {
      incluirArchivo: true,
      disenadorId: OWNER,
    });
  });

  it("404 si no existe, está eliminado o es ajeno", async () => {
    mockGetByIdWithDesigner.mockResolvedValue(null);
    const res = await request(app)
      .get(`/api/v1/productos/mis-disenos/${ID}`)
      .set("Cookie", cookieDueno());
    expect(res.status).toBe(404);
  });

  it("400 si el id no es UUID", async () => {
    const res = await request(app)
      .get("/api/v1/productos/mis-disenos/no-es-uuid")
      .set("Cookie", cookieDueno());
    expect(res.status).toBe(400);
    expect(mockGetByIdWithDesigner).not.toHaveBeenCalled();
  });
});

describe("GET /api/v1/productos/disenadores/:disenadorId/resumen", () => {
  it("es público y devuelve el resumen sin datos privados", async () => {
    mockGetResumen.mockResolvedValue(filaResumen);
    const res = await request(app).get(
      `/api/v1/productos/disenadores/${OWNER}/resumen`,
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      designer: {
        id: OWNER,
        name: "ana_3d",
        initials: "AN",
        tagline: "Diseñador 3D",
        zonaId: 6441,
      },
      totalDisenos: 3,
      totalDescargas: 120,
      ratingPromedio: 4.33,
    });
    expect(JSON.stringify(res.body)).not.toMatch(/email/i);
    expect(mockGetResumen).toHaveBeenCalledWith({ id: OWNER });
    expect(mockGetByIdWithDesigner).not.toHaveBeenCalled();
  });

  it("404 si no existe o no tiene diseños públicos", async () => {
    mockGetResumen.mockResolvedValue(null);
    const res = await request(app).get(
      `/api/v1/productos/disenadores/${OWNER}/resumen`,
    );
    expect(res.status).toBe(404);
  });

  it("400 si disenadorId no es UUID", async () => {
    const res = await request(app).get(
      "/api/v1/productos/disenadores/no-es-uuid/resumen",
    );
    expect(res.status).toBe(400);
    expect(mockGetResumen).not.toHaveBeenCalled();
  });
});

describe("GET /api/v1/productos/disenadores/por-nombre/:nombre/resumen", () => {
  it("busca por username (decodificado y recortado) con la misma forma de respuesta", async () => {
    mockGetResumen.mockResolvedValue(filaResumen);
    const res = await request(app).get(
      "/api/v1/productos/disenadores/por-nombre/Ana_3D/resumen",
    );
    expect(res.status).toBe(200);
    expect(res.body.designer.id).toBe(OWNER);
    expect(mockGetResumen).toHaveBeenCalledWith({ username: "Ana_3D" });
  });

  it("no colisiona con /disenadores/:disenadorId/resumen (no 400 por UUID)", async () => {
    mockGetResumen.mockResolvedValue(null);
    const res = await request(app).get(
      "/api/v1/productos/disenadores/por-nombre/ana/resumen",
    );
    expect(res.status).toBe(404);
    expect(mockGetResumen).toHaveBeenCalledWith({ username: "ana" });
  });

  it("400 si el nombre supera 30 caracteres o es solo espacios", async () => {
    const largo = await request(app).get(
      `/api/v1/productos/disenadores/por-nombre/${"a".repeat(31)}/resumen`,
    );
    const vacio = await request(app).get(
      "/api/v1/productos/disenadores/por-nombre/%20%20/resumen",
    );
    expect(largo.status).toBe(400);
    expect(vacio.status).toBe(400);
    expect(mockGetResumen).not.toHaveBeenCalled();
  });
});

describe("GET /api/v1/productos/mis-disenos (listado propio)", () => {
  it("200 con archivoUrl y Cache-Control: private, no-store", async () => {
    mockGetByDesigner.mockResolvedValue({
      rows: [
        {
          ...filaPlano,
          archivo_url: "https://cdn.test.example/mec3d/modelos/a.pdf",
          total_count: "1",
        },
      ],
      total: 1,
    });
    const res = await request(app)
      .get("/api/v1/productos/mis-disenos?page=1&limit=12")
      .set("Cookie", cookieDueno());
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(res.body.data[0]).toMatchObject({
      id: ID,
      archivoUrl: "https://cdn.test.example/mec3d/modelos/a.pdf",
    });
    expect(mockGetByDesigner).toHaveBeenCalledWith(OWNER, 12, 0);
  });
});

describe("GET /api/v1/productos?q=", () => {
  it("400 si q tiene 1 solo carácter (también tras recortar), sin consultar", async () => {
    for (const q of ["a", "%20a%20", "%EF%BC%85"]) {
      const res = await request(app).get(`/api/v1/productos?q=${q}`);
      expect(res.status).toBe(400);
    }
    expect(mockListado).not.toHaveBeenCalled();
  });

  it("pasa el término normalizado (NFKC) y crudo al repositorio, sin pre-escapar comodines", async () => {
    mockListado.mockResolvedValue({ rows: [], total: 0 });
    // ％＿＼ab -> NFKC -> %_\ab
    const res = await request(app).get(
      `/api/v1/productos?q=${encodeURIComponent(" \uFF05\uFF3F\uFF3Cab ")}`,
    );
    expect(res.status).toBe(200);
    expect(mockListado).toHaveBeenCalledWith(
      expect.objectContaining({ q: "%_\\ab" }),
      12,
      0,
    );
  });

  it("q vacío equivale a ausente", async () => {
    mockListado.mockResolvedValue({ rows: [], total: 0 });
    const res = await request(app).get("/api/v1/productos?q=%20%20");
    expect(res.status).toBe(200);
    expect(mockListado.mock.calls[0][0].q).toBeUndefined();
  });
});

describe("GET /api/v1/productos?disenadorId=", () => {
  it("pasa disenadorId validado al repositorio junto al resto de filtros", async () => {
    mockListado.mockResolvedValue({ rows: [], total: 0 });
    const res = await request(app).get(
      `/api/v1/productos?disenadorId=${OWNER}&categoria=Autos&sortBy=rating`,
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      data: [],
      meta: { page: 1, limit: 12, total: 0, totalPages: 0 },
    });
    expect(mockListado).toHaveBeenCalledWith(
      expect.objectContaining({
        disenadorId: OWNER,
        categoria: "Autos",
        sortBy: "rating",
      }),
      12,
      0,
    );
  });

  it("400 si disenadorId no es UUID", async () => {
    const res = await request(app).get(
      "/api/v1/productos?disenadorId=1%20OR%201=1",
    );
    expect(res.status).toBe(400);
    expect(mockListado).not.toHaveBeenCalled();
  });
});

describe("GET /api/v1/productos/:id", () => {
  it("es público y devuelve el producto directo, sin archivoUrl", async () => {
    mockGetByIdWithDesigner.mockResolvedValue(filaPlano);
    const res = await request(app).get(`/api/v1/productos/${ID}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: ID,
      title: "Plano",
      pesoGramos: 35,
      categoria: "Planos técnicos",
      tecnologia: null,
      materiales: [],
      designer: { name: "Ana", initials: "AN" },
    });
    expect(res.body).not.toHaveProperty("archivoUrl");
    expect(res.body).not.toHaveProperty("archivo_url");
    expect(res.body).not.toHaveProperty("data");
    expect(mockGetByIdWithDesigner).toHaveBeenCalledWith(ID, {});
  });

  it("404 si no existe o está eliminado", async () => {
    mockGetByIdWithDesigner.mockResolvedValue(null);
    const res = await request(app).get(`/api/v1/productos/${ID}`);
    expect(res.status).toBe(404);
  });

  it("400 si el id no es UUID", async () => {
    const res = await request(app).get("/api/v1/productos/no-es-uuid");
    expect(res.status).toBe(400);
    expect(mockGetByIdWithDesigner).not.toHaveBeenCalled();
  });

  it("/mis-disenos no colisiona con /:id (exige token, no 400)", async () => {
    const res = await request(app).get("/api/v1/productos/mis-disenos");
    expect(res.status).toBe(401);
  });

  it("/:id/archivo-preview no colisiona con /:id (exige token)", async () => {
    const res = await request(app).get(
      `/api/v1/productos/${ID}/archivo-preview`,
    );
    expect(res.status).toBe(401);
    expect(mockGetByIdWithDesigner).not.toHaveBeenCalled();
  });
});
