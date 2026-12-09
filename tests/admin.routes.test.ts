// Rutas /admin nuevas: auth (401/403), validación zod (400) y efecto inmediato de la revocación.
process.env.JWT_SECRET ??= "test-jwt-secret-para-tests";

// Roles "en la DB" (requireAdmin y administradorService leen/escriben acá).
const mockRoles = new Map<string, string>();
const mockClient = { query: jest.fn() };

jest.mock("../src/utils/transaction.util", () => ({
  withTransaction: jest.fn((fn: (c: unknown) => unknown) => fn(mockClient)),
}));
jest.mock("../src/repositories/user.repository", () => ({
  userRepository: {
    findById: jest.fn(async (id: string) =>
      mockRoles.has(id) ? { id, rol_principal: mockRoles.get(id) } : null,
    ),
    lockAdmins: jest.fn(async () =>
      [...mockRoles.entries()]
        .filter(([, rol]) => rol === "admin")
        .map(([id]) => ({ id, email: `${id}@x.com` }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    ),
    existeUsuario: jest.fn(async (_db: unknown, id: string) => mockRoles.has(id)),
    listarAdmins: jest.fn(async () => []),
    updateRol: jest.fn(async (id: string, rol: string) => {
      mockRoles.set(id, rol);
      return { id, rol_principal: rol };
    }),
  },
}));
const mockAdminService = {
  resumen: jest.fn(),
  listarCompras: jest.fn(),
  getCompra: jest.fn(),
};
jest.mock("../src/services/admin.service", () => ({
  adminService: mockAdminService,
  mapResolucion: jest.fn(),
}));
const mockBilletera = {
  marcarLotePagado: jest.fn(),
  listarPayoutsPorVendedor: jest.fn(),
  historialPayouts: jest.fn(),
};
jest.mock("../src/services/billetera.service", () => ({
  billeteraService: mockBilletera,
}));
const mockRevision = {
  listarPagos: jest.fn(),
  listarOrdenes: jest.fn(),
  resolverPago: jest.fn(),
  resolverOrden: jest.fn(),
};
jest.mock("../src/services/revision.service", () => ({
  revisionService: mockRevision,
}));

import request from "supertest";
import app from "../src/app";
import { ORIGIN, sessionCookie } from "./helpers/session";
import type { TokenPayload } from "../src/interfaces/auth.interface";

jest.setTimeout(30_000);

const ADMIN = "aaaaaaaa-0000-4000-8000-000000000001";
const ADMIN2 = "aaaaaaaa-0000-4000-8000-000000000002";
const USER = "bbbbbbbb-0000-4000-8000-000000000001";
const UUID = "3f2b8f0e-6c1a-4b7e-9d52-0a1b2c3d4e5f";

const cookie = (id: string, rolPrincipal: TokenPayload["rolPrincipal"] = "admin") =>
  sessionCookie({ id, email: `${id}@x.com`, rolPrincipal });

const get = (ruta: string, id = ADMIN) =>
  request(app).get(`/api/v1/admin${ruta}`).set("Origin", ORIGIN).set("Cookie", cookie(id));
const post = (ruta: string, body: object = {}, id = ADMIN) =>
  request(app)
    .post(`/api/v1/admin${ruta}`)
    .set("Origin", ORIGIN)
    .set("Cookie", cookie(id))
    .send(body);

const ENDPOINTS = [
  ["get", "/resumen"],
  ["get", "/compras"],
  ["get", `/compras/${UUID}`],
  ["get", "/payouts/pendientes/por-vendedor"],
  ["post", "/payouts/lote"],
  ["get", "/payouts/historial"],
  ["get", "/revisiones/pagos"],
  ["get", "/revisiones/ordenes"],
  ["post", `/revisiones/pagos/${UUID}/resolver`],
  ["post", `/revisiones/ordenes/${UUID}/resolver`],
  ["get", "/administradores"],
  ["post", "/administradores"],
  ["post", `/administradores/${UUID}/revocar`],
] as const;

beforeEach(() => {
  mockRoles.clear();
  mockRoles.set(ADMIN, "admin");
  mockRoles.set(ADMIN2, "admin");
  mockRoles.set(USER, "comprador");
  for (const svc of [mockAdminService, mockBilletera, mockRevision]) {
    Object.values(svc).forEach((fn) => fn.mockReset());
  }
  jest.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => jest.restoreAllMocks());

describe("auth de los endpoints /admin nuevos", () => {
  it.each(ENDPOINTS)("%s %s sin sesión: 401", async (metodo, ruta) => {
    const res = await request(app)[metodo](`/api/v1/admin${ruta}`).set("Origin", ORIGIN);
    expect(res.status).toBe(401);
  });

  it.each(ENDPOINTS)("%s %s con un usuario no admin: 403", async (metodo, ruta) => {
    const res = await request(app)
      [metodo](`/api/v1/admin${ruta}`)
      .set("Origin", ORIGIN)
      .set("Cookie", cookie(USER, "comprador"))
      .send({});
    expect(res.status).toBe(403);
  });
});

describe("validación zod", () => {
  const ids = (n: number) =>
    Array.from({ length: n }, (_, i) => `3f2b8f0e-6c1a-4b7e-9d52-${String(i).padStart(12, "0")}`);

  it.each([
    ["sin ids", { movimientoIds: [], referencia: "R" }],
    ["más de 100", { movimientoIds: ids(101), referencia: "R" }],
    ["repetidos", { movimientoIds: [UUID, UUID.toUpperCase()], referencia: "R" }],
    ["no uuid", { movimientoIds: ["x"], referencia: "R" }],
    ["referencia vacía", { movimientoIds: [UUID], referencia: "   " }],
    ["referencia larga", { movimientoIds: [UUID], referencia: "x".repeat(256) }],
  ])("POST /payouts/lote rechaza %s", async (_caso, body) => {
    const res = await post("/payouts/lote", body);
    expect(res.status).toBe(400);
    expect(mockBilletera.marcarLotePagado).not.toHaveBeenCalled();
  });

  it("POST /payouts/lote normaliza y llama al service con el admin de la sesión", async () => {
    mockBilletera.marcarLotePagado.mockResolvedValue({
      lote: { id: "l1" },
      idempotente: false,
    });
    const res = await post("/payouts/lote", {
      movimientoIds: [UUID.toUpperCase()],
      referencia: "  TR-1  ",
    });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      message: "Lote de payouts registrado",
      idempotente: false,
      data: { id: "l1" },
    });
    expect(mockBilletera.marcarLotePagado).toHaveBeenCalledWith([UUID], "TR-1", ADMIN);
  });

  it("POST /payouts/lote idempotente responde 200", async () => {
    mockBilletera.marcarLotePagado.mockResolvedValue({ lote: { id: "l1" }, idempotente: true });
    const res = await post("/payouts/lote", { movimientoIds: [UUID], referencia: "TR-1" });
    expect(res.status).toBe(200);
    expect(res.body.idempotente).toBe(true);
  });

  it.each([
    "estado=pagadx",
    "tipo=otro",
    "desde=ayer",
    "desde=2026-12-01T10:00:00", // sin zona
    "desde=2026-12-02&hasta=2026-12-01",
    `q=${"x".repeat(101)}`,
    "limit=101",
  ])("GET /compras?%s: 400", async (qs) => {
    const res = await get(`/compras?${qs}`);
    expect(res.status).toBe(400);
    expect(mockAdminService.listarCompras).not.toHaveBeenCalled();
  });

  it("GET /compras convierte fechas: hasta de solo día abarca el día completo", async () => {
    mockAdminService.listarCompras.mockResolvedValue({ data: [], meta: {} });
    const res = await get("/compras?desde=2026-12-01&hasta=2026-12-01&q=%20ana%20&tipo=descarga");
    expect(res.status).toBe(200);
    expect(mockAdminService.listarCompras).toHaveBeenCalledWith(
      { page: 1, limit: 12 },
      {
        estado: undefined,
        tipo: "descarga",
        desde: new Date("2026-12-01T00:00:00.000Z"),
        hasta: new Date("2026-12-01T23:59:59.999Z"),
        q: "ana",
      },
    );
  });

  it("GET /compras/:id exige UUID", async () => {
    expect((await get("/compras/123")).status).toBe(400);
  });

  it.each(["usuarioId=no-uuid", "desde=x", `referencia=${"r".repeat(256)}`])(
    "GET /payouts/historial?%s: 400",
    async (qs) => {
      expect((await get(`/payouts/historial?${qs}`)).status).toBe(400);
    },
  );

  it("GET /revisiones/pagos rechaza un estado inválido", async () => {
    expect((await get("/revisiones/pagos?estado=todas")).status).toBe(400);
  });

  it.each([
    ["vacía", { nota: "  " }],
    ["larga", { nota: "n".repeat(1001) }],
    ["ausente", {}],
  ])("resolver revisión con nota %s: 400", async (_c, body) => {
    expect((await post(`/revisiones/pagos/${UUID}/resolver`, body)).status).toBe(400);
    expect((await post(`/revisiones/ordenes/${UUID}/resolver`, body)).status).toBe(400);
    expect(mockRevision.resolverPago).not.toHaveBeenCalled();
  });

  it("resolver revisión de pago pasa id, admin y nota recortada", async () => {
    mockRevision.resolverPago.mockResolvedValue({ data: { id: UUID }, idempotente: false });
    const res = await post(`/revisiones/pagos/${UUID}/resolver`, { nota: "  ok  " });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      message: "Revisión resuelta",
      data: { id: UUID },
      idempotente: false,
    });
    expect(mockRevision.resolverPago).toHaveBeenCalledWith(UUID, ADMIN, "ok");
  });

  it.each([
    ["password débil", { email: "nuevo@x.com", password: "clave123" }],
    ["password corta", { email: "nuevo@x.com", password: "Cl4ve" }],
    ["email inválido", { email: "nuevo", password: "Clave1234" }],
    ["sin password", { email: "nuevo@x.com" }],
  ])("POST /administradores con %s: 400", async (_c, body) => {
    expect((await post("/administradores", body)).status).toBe(400);
  });

  it("POST /administradores/:id/revocar exige UUID", async () => {
    expect((await post("/administradores/123/revocar")).status).toBe(400);
  });
});

describe("revocación de administradores", () => {
  it("no puede revocarse a sí mismo (403 AUTO_REVOCACION)", async () => {
    const res = await post(`/administradores/${ADMIN}/revocar`);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("AUTO_REVOCACION");
    expect(mockRoles.get(ADMIN)).toBe("admin");
  });

  it("revoca a otro admin y la revocación es inmediata aunque su JWT siga diciendo admin", async () => {
    expect((await get("/administradores", ADMIN2)).status).toBe(200);

    const res = await post(`/administradores/${ADMIN2}/revocar`);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      id: ADMIN2,
      email: `${ADMIN2}@x.com`,
      rolPrincipal: "comprador",
    });

    // Misma cookie (JWT con rolPrincipal admin): requireAdmin relee el rol de la DB.
    expect((await get("/resumen", ADMIN2)).status).toBe(403);
    expect((await post(`/administradores/${ADMIN}/revocar`, {}, ADMIN2)).status).toBe(403);
    expect(mockRoles.get(ADMIN)).toBe("admin");
  });

  it("el último admin no puede quedar revocado (409 ULTIMO_ADMIN)", async () => {
    // Carrera: ADMIN2 ya revocó a ADMIN entre requireAdmin y el lock; ADMIN intenta revocar a ADMIN2.
    mockRoles.set(ADMIN, "comprador");
    const { administradorService } = await import("../src/services/administrador.service");
    await expect(administradorService.revocar(ADMIN2, ADMIN)).rejects.toMatchObject({
      statusCode: 409,
      code: "ULTIMO_ADMIN",
    });
    expect(mockRoles.get(ADMIN2)).toBe("admin");
  });
});
