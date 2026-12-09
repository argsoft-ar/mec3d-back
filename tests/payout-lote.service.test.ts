// Lote de payouts: una transferencia para varios movimientos del mismo vendedor, todo o nada,
// idempotente por referencia. También el guard de referencia de lote en el payout individual.
const mockClient = { query: jest.fn() };
const mockMovRepo = {
  lockVariosPorId: jest.fn(),
  existeReferenciaSinLote: jest.fn(),
  marcarPagadosLote: jest.fn(),
  listarPorLote: jest.fn(),
  lockPorId: jest.fn(),
  marcarPagado: jest.fn(),
};
const mockLoteRepo = {
  getPorReferencia: jest.fn(),
  getById: jest.fn(),
  insertar: jest.fn(),
  existeReferencia: jest.fn(),
};
const mockUserRepo = { getCuentaPayout: jest.fn() };

jest.mock("../src/utils/transaction.util", () => ({
  withTransaction: jest.fn((fn: (c: unknown) => unknown) => fn(mockClient)),
}));
jest.mock("../src/repositories/movimiento.repository", () => ({
  movimientoRepository: mockMovRepo,
}));
jest.mock("../src/repositories/payout-lote.repository", () => ({
  payoutLoteRepository: mockLoteRepo,
}));
jest.mock("../src/repositories/user.repository", () => ({
  userRepository: mockUserRepo,
}));

import { billeteraService } from "../src/services/billetera.service";
import type { MovimientoRow } from "../src/interfaces/pago.interface";

const ADMIN = "aaaaaaaa-0000-4000-8000-000000000001";
const VEND = "bbbbbbbb-0000-4000-8000-000000000001";
const OTRO = "bbbbbbbb-0000-4000-8000-000000000002";
const M1 = "11111111-0000-4000-8000-000000000001";
const M2 = "22222222-0000-4000-8000-000000000002";
const LOTE = "cccccccc-0000-4000-8000-000000000001";
const AYER = new Date(Date.now() - 86_400_000).toISOString();

const mov = (id: string, extra: Partial<MovimientoRow> = {}): MovimientoRow => ({
  id,
  pago_id: "p",
  compra_id: "c",
  orden_id: null,
  usuario_id: VEND,
  tipo: "pago_disenador",
  monto_centavos: "900",
  estado: "pendiente_payout",
  payout_referencia: null,
  payout_destino: null,
  payout_admin_id: null,
  payout_lote_id: null,
  liberado_en: AYER,
  liberable_desde: AYER,
  pagado_en: null,
  creado_en: AYER,
  ...extra,
});

const loteRow = {
  id: LOTE,
  usuario_id: VEND,
  usuario_email: "vend@x.com",
  usuario_username: "vend",
  referencia: "TR-1",
  destino: "alias.vend",
  monto_total_centavos: "1800",
  cantidad: 2,
  admin_id: ADMIN,
  admin_email: "admin@x.com",
  creado_en: AYER,
};

beforeEach(() => {
  for (const repo of [mockMovRepo, mockLoteRepo, mockUserRepo]) {
    Object.values(repo).forEach((fn) => fn.mockReset());
  }
  mockLoteRepo.getPorReferencia.mockResolvedValue(null);
  mockLoteRepo.existeReferencia.mockResolvedValue(false);
  mockMovRepo.existeReferenciaSinLote.mockResolvedValue(false);
  mockUserRepo.getCuentaPayout.mockResolvedValue({
    cuenta_mercadopago: "alias.vend",
    cuenta_mercadopago_actualizada_en: null,
  });
  mockLoteRepo.insertar.mockResolvedValue(LOTE);
  mockLoteRepo.getById.mockResolvedValue(loteRow);
});

const sinEscrituras = () => {
  expect(mockLoteRepo.insertar).not.toHaveBeenCalled();
  expect(mockMovRepo.marcarPagadosLote).not.toHaveBeenCalled();
};

const lote = (ids = [M2, M1], ref = "TR-1") =>
  billeteraService.marcarLotePagado(ids, ref, ADMIN);

describe("billeteraService.marcarLotePagado", () => {
  it("registra el lote: lock de los ids, un INSERT y todos pagados con la misma referencia/destino/admin", async () => {
    mockMovRepo.lockVariosPorId.mockResolvedValue([mov(M1), mov(M2)]);
    mockMovRepo.marcarPagadosLote.mockResolvedValue([
      mov(M2, { estado: "pagado" }),
      mov(M1, { estado: "pagado" }),
    ]);

    const r = await lote();

    expect(r.idempotente).toBe(false);
    expect(mockMovRepo.lockVariosPorId).toHaveBeenCalledWith(mockClient, [M2, M1]);
    expect(mockLoteRepo.insertar).toHaveBeenCalledWith(mockClient, {
      usuarioId: VEND,
      referencia: "TR-1",
      destino: "alias.vend",
      montoTotalCentavos: 1800,
      cantidad: 2,
      adminId: ADMIN,
    });
    expect(mockMovRepo.marcarPagadosLote).toHaveBeenCalledWith(
      mockClient,
      [M2, M1],
      "TR-1",
      { destino: "alias.vend", adminId: ADMIN, loteId: LOTE },
    );
    expect(r.lote).toMatchObject({
      id: LOTE,
      montoTotalCentavos: 1800,
      admin: { id: ADMIN, email: "admin@x.com" },
    });
    expect(r.lote.movimientos.map((m) => m.id)).toEqual([M1, M2]);
  });

  it("todos deben ser del mismo vendedor (409 sin escribir)", async () => {
    mockMovRepo.lockVariosPorId.mockResolvedValue([
      mov(M1),
      mov(M2, { usuario_id: OTRO }),
    ]);
    await expect(lote()).rejects.toMatchObject({
      statusCode: 409,
      code: "VENDEDORES_DISTINTOS",
    });
    sinEscrituras();
  });

  it("todo o nada: uno en retención rechaza el lote completo", async () => {
    mockMovRepo.lockVariosPorId.mockResolvedValue([
      mov(M1),
      mov(M2, { liberable_desde: new Date(Date.now() + 86_400_000).toISOString() }),
    ]);
    await expect(lote()).rejects.toMatchObject({ statusCode: 409, code: "EN_RETENCION" });
    sinEscrituras();
  });

  it("todo o nada: si el UPDATE no alcanza a todos, falla (rollback)", async () => {
    mockMovRepo.lockVariosPorId.mockResolvedValue([mov(M1), mov(M2)]);
    mockMovRepo.marcarPagadosLote.mockResolvedValue([mov(M1, { estado: "pagado" })]);
    await expect(lote()).rejects.toMatchObject({ statusCode: 409, code: "NO_PENDIENTE" });
  });

  it("movimiento ya pagado con otra referencia: 409", async () => {
    mockMovRepo.lockVariosPorId.mockResolvedValue([
      mov(M1),
      mov(M2, { estado: "pagado", payout_referencia: "OTRA" }),
    ]);
    await expect(lote()).rejects.toMatchObject({ statusCode: 409, code: "PAYOUT_YA_PAGADO" });
    sinEscrituras();
  });

  it("movimiento no pendiente (retenido): 409", async () => {
    mockMovRepo.lockVariosPorId.mockResolvedValue([mov(M1), mov(M2, { estado: "retenido" })]);
    await expect(lote()).rejects.toMatchObject({ statusCode: 409, code: "NO_PENDIENTE" });
    sinEscrituras();
  });

  it("movimiento inexistente: 404", async () => {
    mockMovRepo.lockVariosPorId.mockResolvedValue([mov(M1)]);
    await expect(lote()).rejects.toMatchObject({ statusCode: 404 });
    sinEscrituras();
  });

  it("cuenta sin configurar o en cooldown: 409", async () => {
    mockMovRepo.lockVariosPorId.mockResolvedValue([mov(M1), mov(M2)]);
    mockUserRepo.getCuentaPayout.mockResolvedValueOnce({
      cuenta_mercadopago: null,
      cuenta_mercadopago_actualizada_en: null,
    });
    await expect(lote()).rejects.toMatchObject({ code: "CUENTA_NO_CONFIGURADA" });
    mockUserRepo.getCuentaPayout.mockResolvedValueOnce({
      cuenta_mercadopago: "alias.vend",
      cuenta_mercadopago_actualizada_en: new Date().toISOString(),
    });
    await expect(lote()).rejects.toMatchObject({ code: "CUENTA_EN_COOLDOWN" });
    sinEscrituras();
  });

  it("idempotente: misma referencia y mismo conjunto devuelve el lote existente", async () => {
    const pagados = [
      mov(M1, { estado: "pagado", payout_referencia: "TR-1", payout_lote_id: LOTE }),
      mov(M2, { estado: "pagado", payout_referencia: "TR-1", payout_lote_id: LOTE }),
    ];
    mockMovRepo.lockVariosPorId.mockResolvedValue(pagados);
    mockLoteRepo.getPorReferencia.mockResolvedValue(loteRow);
    mockMovRepo.listarPorLote.mockResolvedValue(pagados);

    const r = await lote();

    expect(r.idempotente).toBe(true);
    expect(r.lote.id).toBe(LOTE);
    sinEscrituras();
  });

  it("referencia ya usada para otro conjunto: 409", async () => {
    mockMovRepo.lockVariosPorId.mockResolvedValue([mov(M1)]);
    mockLoteRepo.getPorReferencia.mockResolvedValue(loteRow);
    mockMovRepo.listarPorLote.mockResolvedValue([
      mov(M1, { estado: "pagado" }),
      mov(M2, { estado: "pagado" }),
    ]);
    await expect(lote([M1])).rejects.toMatchObject({
      statusCode: 409,
      code: "REFERENCIA_EN_USO",
    });
    sinEscrituras();
  });

  it("referencia ya usada en un payout individual: 409", async () => {
    mockMovRepo.lockVariosPorId.mockResolvedValue([mov(M1), mov(M2)]);
    mockMovRepo.existeReferenciaSinLote.mockResolvedValue(true);
    await expect(lote()).rejects.toMatchObject({ code: "REFERENCIA_EN_USO" });
    sinEscrituras();
  });

  it("carrera por la misma referencia (UNIQUE): 409 en vez de 500", async () => {
    mockMovRepo.lockVariosPorId.mockResolvedValue([mov(M1), mov(M2)]);
    mockLoteRepo.insertar.mockRejectedValue(
      Object.assign(new Error("dup"), { code: "23505" }),
    );
    await expect(lote()).rejects.toMatchObject({ statusCode: 409, code: "REFERENCIA_EN_USO" });
    expect(mockMovRepo.marcarPagadosLote).not.toHaveBeenCalled();
  });
});

describe("billeteraService.marcarPayoutPagado (contrato existente)", () => {
  it("rechaza una referencia que ya pertenece a un lote", async () => {
    mockMovRepo.lockPorId.mockResolvedValue(mov(M1));
    mockLoteRepo.existeReferencia.mockResolvedValue(true);
    await expect(
      billeteraService.marcarPayoutPagado(M1, "TR-1", ADMIN),
    ).rejects.toMatchObject({ statusCode: 409, code: "REFERENCIA_EN_USO" });
    expect(mockMovRepo.marcarPagado).not.toHaveBeenCalled();
  });

  it("sigue siendo idempotente con la misma referencia", async () => {
    mockMovRepo.lockPorId.mockResolvedValue(
      mov(M1, { estado: "pagado", payout_referencia: "TR-9" }),
    );
    await expect(
      billeteraService.marcarPayoutPagado(M1, "TR-9", ADMIN),
    ).resolves.toMatchObject({ id: M1, estado: "pagado" });
  });
});
