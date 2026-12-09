// Revisiones admin (solo marcan revisado con nota) y gestión de administradores.
const mockClient = { query: jest.fn() };
const mockPagoRepo = {
  lockById: jest.fn(),
  resolverRevision: jest.fn(),
  getRevision: jest.fn(),
};
const mockOrdenRepo = {
  lockById: jest.fn(),
  resolverRevision: jest.fn(),
  getRevision: jest.fn(),
};
const mockUserRepo = {
  lockAdmins: jest.fn(),
  existeUsuario: jest.fn(),
  updateRol: jest.fn(),
  findByEmail: jest.fn(),
  isUsernameTaken: jest.fn(),
  crearAdmin: jest.fn(),
};

jest.mock("../src/utils/transaction.util", () => ({
  withTransaction: jest.fn((fn: (c: unknown) => unknown) => fn(mockClient)),
}));
jest.mock("../src/repositories/pago.repository", () => ({
  pagoRepository: mockPagoRepo,
}));
jest.mock("../src/repositories/orden-fabricacion.repository", () => ({
  ordenFabricacionRepository: mockOrdenRepo,
}));
jest.mock("../src/repositories/user.repository", () => ({
  userRepository: mockUserRepo,
}));
jest.mock("bcrypt", () => ({ hash: jest.fn(async () => "$2b$12$hash") }));

import { revisionService } from "../src/services/revision.service";
import { administradorService } from "../src/services/administrador.service";

const ADMIN = "aaaaaaaa-0000-4000-8000-000000000001";
const ADMIN2 = "aaaaaaaa-0000-4000-8000-000000000002";
const ID = "dddddddd-0000-4000-8000-000000000001";

const revisionPagoRow = {
  id: ID,
  compra_id: "c",
  orden_id: null,
  estado: "aprobado",
  monto_centavos: "1000",
  moneda: "ARS",
  mp_status: "approved",
  reembolso_pendiente: false,
  revision_motivo: "refund_parcial_en_mp",
  payouts_pagados_al_reembolsar: 0,
  revision_resuelta_por: ADMIN,
  revision_resuelta_por_email: "admin@x.com",
  revision_resuelta_en: "2026-12-01T00:00:00Z",
  revision_nota: "ok",
  creado_en: "2026-11-01T00:00:00Z",
  actualizado_en: "2026-12-01T00:00:00Z",
  compra_estado: "completada",
  compra_tipo: "descarga",
  compra_monto_centavos: "1000",
  comprador_id: "u1",
  comprador_email: "comp@x.com",
  disenador_id: "u2",
  disenador_email: "dis@x.com",
};

beforeEach(() => {
  for (const repo of [mockPagoRepo, mockOrdenRepo, mockUserRepo]) {
    Object.values(repo).forEach((fn) => fn.mockReset());
  }
  mockPagoRepo.getRevision.mockResolvedValue(revisionPagoRow);
  mockPagoRepo.resolverRevision.mockResolvedValue(true);
  mockOrdenRepo.resolverRevision.mockResolvedValue(true);
});

describe("revisionService.resolverPago", () => {
  const pago = (extra: Record<string, unknown>) => ({
    id: ID,
    revision_admin: true,
    revision_resuelta_en: null,
    revision_nota: null,
    ...extra,
  });

  it("marca la revisión como resuelta con lock y devuelve quién resolvió", async () => {
    mockPagoRepo.lockById.mockResolvedValue(pago({}));
    const r = await revisionService.resolverPago(ID, ADMIN, "ok");
    expect(mockPagoRepo.lockById).toHaveBeenCalledWith(mockClient, ID);
    expect(mockPagoRepo.resolverRevision).toHaveBeenCalledWith(mockClient, ID, ADMIN, "ok");
    expect(r.idempotente).toBe(false);
    expect(r.data.resolucion).toEqual({
      admin: { id: ADMIN, email: "admin@x.com" },
      resueltaEn: "2026-12-01T00:00:00Z",
      nota: "ok",
    });
  });

  it("misma nota sobre una revisión ya resuelta: idempotente, no escribe", async () => {
    mockPagoRepo.lockById.mockResolvedValue(
      pago({ revision_resuelta_en: "2026-12-01T00:00:00Z", revision_nota: "ok" }),
    );
    const r = await revisionService.resolverPago(ID, ADMIN, "ok");
    expect(r.idempotente).toBe(true);
    expect(mockPagoRepo.resolverRevision).not.toHaveBeenCalled();
  });

  it("otra nota sobre una revisión ya resuelta: 409", async () => {
    mockPagoRepo.lockById.mockResolvedValue(
      pago({ revision_resuelta_en: "2026-12-01T00:00:00Z", revision_nota: "ok" }),
    );
    await expect(
      revisionService.resolverPago(ID, ADMIN, "distinta"),
    ).rejects.toMatchObject({ statusCode: 409, code: "REVISION_YA_RESUELTA" });
    expect(mockPagoRepo.resolverRevision).not.toHaveBeenCalled();
  });

  it("pago no marcado para revisión: 409; inexistente: 404", async () => {
    mockPagoRepo.lockById.mockResolvedValueOnce(pago({ revision_admin: false }));
    await expect(revisionService.resolverPago(ID, ADMIN, "ok")).rejects.toMatchObject({
      statusCode: 409,
      code: "NO_EN_REVISION",
    });
    mockPagoRepo.lockById.mockResolvedValueOnce(null);
    await expect(revisionService.resolverPago(ID, ADMIN, "ok")).rejects.toMatchObject({
      statusCode: 404,
    });
  });
});

describe("revisionService.resolverOrden", () => {
  it("orden sin revisión pendiente: 409 y sin escrituras", async () => {
    mockOrdenRepo.lockById.mockResolvedValue({
      id: ID,
      requiere_revision_admin: false,
      revision_resuelta_en: null,
      revision_nota: null,
    });
    await expect(revisionService.resolverOrden(ID, ADMIN, "ok")).rejects.toMatchObject({
      code: "NO_EN_REVISION",
    });
    expect(mockOrdenRepo.resolverRevision).not.toHaveBeenCalled();
  });

  it("resuelve una orden en revisión", async () => {
    mockOrdenRepo.lockById.mockResolvedValue({
      id: ID,
      requiere_revision_admin: true,
      revision_resuelta_en: null,
      revision_nota: null,
    });
    mockOrdenRepo.getRevision.mockResolvedValue({
      id: ID,
      compra_id: "c",
      estado: "confirmada",
      precio_acordado: "50.00",
      revision_motivo: "entrega_vencida",
      revision_desde: "2026-11-01T00:00:00Z",
      confirmada_en: "2026-10-01T00:00:00Z",
      revision_resuelta_por: ADMIN,
      revision_resuelta_por_email: "admin@x.com",
      revision_resuelta_en: "2026-12-01T00:00:00Z",
      revision_nota: "ok",
      compra_estado: "pagada",
      compra_monto_centavos: "5000",
      comprador_id: "u1",
      comprador_email: "comp@x.com",
      fabricante_id: "u3",
      fabricante_email: "fab@x.com",
    });
    const r = await revisionService.resolverOrden(ID, ADMIN, "ok");
    expect(mockOrdenRepo.resolverRevision).toHaveBeenCalledWith(mockClient, ID, ADMIN, "ok");
    expect(r.data).toMatchObject({
      precioAcordado: 50,
      compra: { montoCentavos: 5000 },
      fabricante: { email: "fab@x.com" },
      resolucion: { admin: { email: "admin@x.com" } },
    });
  });
});

describe("administradorService.revocar", () => {
  const admins = (...ids: string[]) =>
    ids.map((id) => ({ id, email: `${id}@x.com` }));

  it("no puede revocarse a sí mismo (403 sin abrir transacción)", async () => {
    await expect(administradorService.revocar(ADMIN, ADMIN)).rejects.toMatchObject({
      statusCode: 403,
      code: "AUTO_REVOCACION",
    });
    expect(mockUserRepo.lockAdmins).not.toHaveBeenCalled();
  });

  it("revoca a otro admin: lock de todos los admins y rol -> comprador", async () => {
    mockUserRepo.lockAdmins.mockResolvedValue(admins(ADMIN, ADMIN2));
    mockUserRepo.updateRol.mockResolvedValue({ id: ADMIN2 });
    await expect(administradorService.revocar(ADMIN2, ADMIN)).resolves.toEqual({
      id: ADMIN2,
      email: `${ADMIN2}@x.com`,
      rolPrincipal: "comprador",
    });
    expect(mockUserRepo.lockAdmins).toHaveBeenCalledWith(mockClient);
    expect(mockUserRepo.updateRol).toHaveBeenCalledWith(ADMIN2, "comprador", mockClient);
  });

  it("carrera de revocación mutua: si el objetivo es el último admin, 409 y no escribe", async () => {
    // ADMIN ya fue revocado por ADMIN2 en otra transacción: solo queda ADMIN2.
    mockUserRepo.lockAdmins.mockResolvedValue(admins(ADMIN2));
    await expect(administradorService.revocar(ADMIN2, ADMIN)).rejects.toMatchObject({
      statusCode: 409,
      code: "ULTIMO_ADMIN",
    });
    expect(mockUserRepo.updateRol).not.toHaveBeenCalled();
  });

  it("actor que ya no es admin: 403", async () => {
    mockUserRepo.lockAdmins.mockResolvedValue(admins(ADMIN2, "otro"));
    await expect(administradorService.revocar(ADMIN2, ADMIN)).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(mockUserRepo.updateRol).not.toHaveBeenCalled();
  });

  it("objetivo que no es admin: 409; inexistente: 404", async () => {
    mockUserRepo.lockAdmins.mockResolvedValue(admins(ADMIN, ADMIN2));
    mockUserRepo.existeUsuario.mockResolvedValueOnce(true);
    await expect(administradorService.revocar(ID, ADMIN)).rejects.toMatchObject({
      code: "NO_ES_ADMIN",
    });
    mockUserRepo.existeUsuario.mockResolvedValueOnce(false);
    await expect(administradorService.revocar(ID, ADMIN)).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(mockUserRepo.updateRol).not.toHaveBeenCalled();
  });
});

describe("administradorService.crear", () => {
  it("crea una cuenta nueva admin con email normalizado y hash bcrypt", async () => {
    mockUserRepo.findByEmail.mockResolvedValue(null);
    mockUserRepo.crearAdmin.mockResolvedValue({
      id: ADMIN2,
      email: "nuevo@x.com",
      username: null,
      creado_en: "2026-12-03T00:00:00Z",
      creado_por_admin_id: ADMIN,
      creado_por_email: "admin@x.com",
    });
    const r = await administradorService.crear(
      { email: " Nuevo@X.com ", password: "Clave1234" },
      ADMIN,
    );
    expect(mockUserRepo.findByEmail).toHaveBeenCalledWith("nuevo@x.com");
    expect(mockUserRepo.crearAdmin).toHaveBeenCalledWith({
      email: "nuevo@x.com",
      username: null,
      passwordHash: "$2b$12$hash",
      creadoPorAdminId: ADMIN,
    });
    expect(r).toEqual({
      id: ADMIN2,
      email: "nuevo@x.com",
      username: null,
      creadoEn: "2026-12-03T00:00:00Z",
      creadoPor: { id: ADMIN, email: "admin@x.com" },
    });
    expect(JSON.stringify(r)).not.toContain("hash");
  });

  it("email existente: 409 (nunca promueve al usuario)", async () => {
    mockUserRepo.findByEmail.mockResolvedValue({ id: "x", rol_principal: "comprador" });
    await expect(
      administradorService.crear({ email: "a@x.com", password: "Clave1234" }, ADMIN),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(mockUserRepo.crearAdmin).not.toHaveBeenCalled();
  });

  it("carrera en el INSERT (23505): 409", async () => {
    mockUserRepo.findByEmail.mockResolvedValue(null);
    mockUserRepo.crearAdmin.mockRejectedValue(
      Object.assign(new Error("dup"), { code: "23505", constraint: "usuarios_email_key" }),
    );
    await expect(
      administradorService.crear({ email: "a@x.com", password: "Clave1234" }, ADMIN),
    ).rejects.toMatchObject({ statusCode: 409 });
  });
});
