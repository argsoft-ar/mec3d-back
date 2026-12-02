process.env.JWT_SECRET ??= "test-jwt-secret-para-tests";
process.env.MP_ACCESS_TOKEN = "TEST-token";
process.env.MP_WEBHOOK_SECRET = "secreto-webhook-de-prueba";
process.env.MP_NOTIFICATION_URL =
  "https://api.example.com/api/v1/webhooks/mercadopago";
process.env.FRONTEND_URL = "https://front.example.com";

const mockClient = { query: jest.fn() };
jest.mock("../src/utils/transaction.util", () => ({
  withTransaction: (fn: (c: unknown) => unknown) => fn(mockClient),
}));
jest.mock("../src/repositories/user.repository", () => ({
  userRepository: { findById: jest.fn() },
}));

import request from "supertest";
import app from "../src/app";
import { ORIGIN } from "./helpers/session";
import pool from "../src/config/db.config";
import { generateToken } from "../src/utils/jwt.util";
import { compraRepository } from "../src/repositories/compra.repository";
import { ordenFabricacionRepository } from "../src/repositories/orden-fabricacion.repository";
import { pagoRepository } from "../src/repositories/pago.repository";

jest.setTimeout(30_000);

const COMPRA_ID = "2a2b8f0e-6c1a-4b7e-9d52-0a1b2c3d4e5f";
const COMPRADOR = "5c2b8f0e-6c1a-4b7e-9d52-0a1b2c3d4e5f";
const AJENO = "7e2b8f0e-6c1a-4b7e-9d52-0a1b2c3d4e5f";

const auth = (id: string) =>
  `mec3d_session=${generateToken({ id, email: "x@mec3d.com", rolPrincipal: "comprador" })}`;

const filaCompra = (extra: Record<string, unknown> = {}) => ({
  id: COMPRA_ID,
  id_comprador: COMPRADOR,
  id_modelo: "4a2b8f0e-6c1a-4b7e-9d52-0a1b2c3d4e5f",
  tipo: "descarga",
  estado: "pendiente_pago",
  monto_centavos: "10000",
  ...extra,
});

beforeEach(() => {
  jest.spyOn(console, "error").mockImplementation(() => undefined);
  jest
    .spyOn(compraRepository, "lockById")
    .mockResolvedValue(filaCompra() as never);
  jest.spyOn(compraRepository, "cancelar").mockResolvedValue(true);
  jest
    .spyOn(ordenFabricacionRepository, "cancelarAbiertasPorCompra")
    .mockResolvedValue([]);
  jest.spyOn(pagoRepository, "lockPorCompra").mockResolvedValue([]);
  jest
    .spyOn(pagoRepository, "rechazarPendientesPorCompra")
    .mockResolvedValue(0);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("POST /compras/:id/cancelar", () => {
  const ruta = `/api/v1/compras/${COMPRA_ID}/cancelar`;

  it("exige token", async () => {
    expect((await request(app).post(ruta).set("Origin", ORIGIN)).status).toBe(
      401,
    );
  });

  it("valida que el id sea UUID", async () => {
    const res = await request(app)
      .post("/api/v1/compras/no-uuid/cancelar")
      .set("Origin", ORIGIN)
      .set("Cookie", auth(COMPRADOR));
    expect(res.status).toBe(400);
  });

  it("el comprador cancela su compra pendiente: 200 { message, data }", async () => {
    const res = await request(app)
      .post(ruta)
      .set("Origin", ORIGIN)
      .set("Cookie", auth(COMPRADOR));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      message: "Compra cancelada",
      data: { compraId: COMPRA_ID, estado: "cancelada" },
    });
    expect(compraRepository.cancelar).toHaveBeenCalledWith(
      mockClient,
      COMPRA_ID,
    );
  });

  it("otro usuario recibe 403 y no se cancela nada", async () => {
    const res = await request(app)
      .post(ruta)
      .set("Origin", ORIGIN)
      .set("Cookie", auth(AJENO));
    expect(res.status).toBe(403);
    expect(compraRepository.cancelar).not.toHaveBeenCalled();
  });

  it("compra inexistente: 404", async () => {
    jest.spyOn(compraRepository, "lockById").mockResolvedValue(null);
    const res = await request(app)
      .post(ruta)
      .set("Origin", ORIGIN)
      .set("Cookie", auth(COMPRADOR));
    expect(res.status).toBe(404);
  });

  it("compra pagada: 409 COMPRA_NO_CANCELABLE", async () => {
    jest
      .spyOn(compraRepository, "lockById")
      .mockResolvedValue(filaCompra({ estado: "pagada" }) as never);
    const res = await request(app)
      .post(ruta)
      .set("Origin", ORIGIN)
      .set("Cookie", auth(COMPRADOR));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("COMPRA_NO_CANCELABLE");
    expect(compraRepository.cancelar).not.toHaveBeenCalled();
  });

  it("pago aprobado todavía no reflejado en la compra: 409 COMPRA_NO_CANCELABLE", async () => {
    jest
      .spyOn(pagoRepository, "lockPorCompra")
      .mockResolvedValue([{ id: "p1", estado: "aprobado" }] as never);
    const res = await request(app)
      .post(ruta)
      .set("Origin", ORIGIN)
      .set("Cookie", auth(COMPRADOR));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("COMPRA_NO_CANCELABLE");
    expect(compraRepository.cancelar).not.toHaveBeenCalled();
  });
});

describe("POST /compras/:id/pagar sobre una compra cancelada", () => {
  it("responde 409 sin crear un intento de pago", async () => {
    jest
      .spyOn(compraRepository, "lockById")
      .mockResolvedValue(filaCompra({ estado: "cancelada" }) as never);
    const crear = jest.spyOn(pagoRepository, "crearPendiente");
    const res = await request(app)
      .post(`/api/v1/compras/${COMPRA_ID}/pagar`)
      .set("Origin", ORIGIN)
      .set("Cookie", auth(COMPRADOR));
    expect(res.status).toBe(409);
    expect(crear).not.toHaveBeenCalled();
  });
});

describe("GET /compras/mis-compras", () => {
  it("excluye las compras canceladas en la consulta", async () => {
    const query = jest
      .spyOn(pool, "query")
      .mockResolvedValue({ rows: [] } as never);
    const res = await request(app)
      .get("/api/v1/compras/mis-compras")
      .set("Origin", ORIGIN)
      .set("Cookie", auth(COMPRADOR));
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toMatch(/c\.estado <> 'cancelada'/);
    expect(sql).toMatch(/c\.oculta_en IS NULL/);
    expect(params).toEqual([COMPRADOR]);
  });
});

describe("DELETE /compras/:id (ocultar de Mis compras)", () => {
  const ruta = `/api/v1/compras/${COMPRA_ID}`;
  const borrar = (path = ruta, user: string | null = COMPRADOR) => {
    const req = request(app).delete(path).set("Origin", ORIGIN);
    return user ? req.set("Cookie", auth(user)) : req;
  };
  // pool.query: 1º el UPDATE guardado; 2º (si no actualizó) la lectura de diagnóstico.
  const mockPool = (actualizadas: number, diagnostico?: unknown) =>
    jest
      .spyOn(pool, "query")
      .mockResolvedValueOnce({
        rowCount: actualizadas,
        rows: actualizadas ? [{ id: COMPRA_ID }] : [],
      } as never)
      .mockResolvedValueOnce({
        rows: diagnostico ? [diagnostico] : [],
      } as never);

  it("exige token", async () => {
    expect((await borrar(ruta, null)).status).toBe(401);
  });

  it("valida que el id sea UUID", async () => {
    const query = jest.spyOn(pool, "query");
    expect((await borrar("/api/v1/compras/no-uuid")).status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it("éxito: 204 sin cuerpo con un único UPDATE guardado por dueño, estado y orden activa", async () => {
    const query = mockPool(1);
    const res = await borrar();
    expect(res.status).toBe(204);
    expect(res.text).toBe("");
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toMatch(/UPDATE compras c SET oculta_en = now\(\)/);
    expect(sql).toMatch(/c\.id = \$1 AND c\.id_comprador = \$2/);
    expect(sql).toMatch(/c\.oculta_en IS NULL/);
    expect(sql).toMatch(/c\.estado = ANY\(\$3::text\[\]\)/);
    expect(sql).toMatch(
      /NOT EXISTS \([\s\S]*ordenes_fabricacion[\s\S]*NOT IN \('cancelado', 'rechazado', 'completado'\)/,
    );
    expect(params).toEqual([
      COMPRA_ID,
      COMPRADOR,
      ["reembolsada", "cancelada"],
    ]);
  });

  it("compra de otro usuario: 404 (igual que inexistente)", async () => {
    const query = mockPool(0);
    const res = await borrar(ruta, AJENO);
    expect(res.status).toBe(404);
    const [, params] = query.mock.calls[1] as unknown as [string, unknown[]];
    expect(params).toEqual([COMPRA_ID, AJENO]);
  });

  it("estado no ocultable (pagada): 409 COMPRA_NO_OCULTABLE", async () => {
    mockPool(0, { estado: "pagada", oculta_en: null, orden_activa: false });
    const res = await borrar();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("COMPRA_NO_OCULTABLE");
  });

  it("orden de fabricación activa: 409 COMPRA_NO_OCULTABLE", async () => {
    mockPool(0, { estado: "cancelada", oculta_en: null, orden_activa: true });
    const res = await borrar();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("COMPRA_NO_OCULTABLE");
  });

  it("ya oculta: 204 (idempotente)", async () => {
    mockPool(0, {
      estado: "reembolsada",
      oculta_en: "2026-11-30T10:00:00Z",
      orden_activa: false,
    });
    expect((await borrar()).status).toBe(204);
  });

  // Va al final del describe: agota el cupo del usuario (no se reinicia entre tests).
  it("limiter propio: 60 por usuario cada 15 min (más que el cupo de pagoLimiter), luego 429", async () => {
    const USUARIO_LIMITE = "9d2b8f0e-6c1a-4b7e-9d52-0a1b2c3d4e5f";
    jest
      .spyOn(pool, "query")
      .mockResolvedValue({ rowCount: 1, rows: [{ id: COMPRA_ID }] } as never);
    for (let i = 0; i < 60; i++) {
      expect((await borrar(ruta, USUARIO_LIMITE)).status).toBe(204);
    }
    const bloqueada = await borrar(ruta, USUARIO_LIMITE);
    expect(bloqueada.status).toBe(429);
    expect(bloqueada.body).toEqual({
      error: "Demasiadas compras ocultadas, intente más tarde",
    });
    // Es por usuario: otro comprador no queda afectado.
    expect((await borrar(ruta, AJENO)).status).not.toBe(429);
  });
});
