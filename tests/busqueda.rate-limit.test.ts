process.env.JWT_SECRET ??= "test-jwt-secret-para-tests";

const mockListado = jest.fn();
jest.mock("../src/repositories/diseno.repository", () => ({
  disenoRepository: {
    ...jest.requireActual("../src/repositories/diseno.repository")
      .disenoRepository,
    getAllProductsPaginated: (...args: unknown[]) => mockListado(...args),
  },
}));

import type { Request } from "express";
import request from "supertest";
import app from "../src/app";
import { tieneBusqueda } from "../src/middlewares/rate-limit.middleware";

jest.setTimeout(60_000);

beforeEach(() => {
  mockListado.mockReset();
  mockListado.mockResolvedValue({ rows: [], total: 0 });
});

const conQuery = (query: Record<string, unknown>) =>
  ({ query }) as unknown as Request;

describe("tieneBusqueda", () => {
  it.each([
    [{}, false],
    [{ q: "" }, false],
    [{ q: "   " }, false],
    [{ page: "2" }, false],
    [{ q: "a" }, true],
    [{ q: "engranaje" }, true],
    [{ q: ["a", "b"] }, true],
  ])("%j -> %s", (query, esperado) => {
    expect(tieneBusqueda(conQuery(query))).toBe(esperado);
  });
});

describe("busquedaLimiter en GET /api/v1/productos", () => {
  // Un solo test: el cupo por IP (60/min) no se reinicia entre tests.
  it("60 búsquedas por minuto por IP (incluye q inválido), luego 429; sin q no cuenta ni se bloquea", async () => {
    // Sin q: no consume cupo del limiter de búsqueda.
    for (let i = 0; i < 5; i++) {
      const res = await request(app).get("/api/v1/productos");
      expect(res.status).toBe(200);
    }

    // q de 1 carácter: 400, pero cuenta para el límite.
    const invalida = await request(app).get("/api/v1/productos?q=a");
    expect(invalida.status).toBe(400);

    const estados: number[] = [];
    for (let i = 0; i < 70; i++) {
      const res = await request(app).get(`/api/v1/productos?q=eje${i}`);
      estados.push(res.status);
      if (res.status === 429) {
        expect(res.body).toEqual({
          error: "Demasiadas búsquedas, intente más tarde",
        });
        break;
      }
    }
    expect(estados).toHaveLength(60); // 59 permitidas + la 429 (la inválida usó 1 cupo)
    expect(estados.slice(0, -1).every((s) => s === 200)).toBe(true);
    expect(estados[estados.length - 1]).toBe(429);
    expect(mockListado).toHaveBeenCalledTimes(5 + 59);

    // El listado sin q (y con q en blanco) sigue disponible.
    expect((await request(app).get("/api/v1/productos")).status).toBe(200);
    expect((await request(app).get("/api/v1/productos?q=%20")).status).toBe(
      200,
    );
  });
});
