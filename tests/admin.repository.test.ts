// SQL de reapertura de revisiones y del listado de compras admin (sin DB: se inspecciona el SQL).
const mockQuery = jest.fn();

jest.mock("../src/config/db.config", () => ({
  __esModule: true,
  default: { query: mockQuery },
}));

import { pagoRepository } from "../src/repositories/pago.repository";
import { ordenFabricacionRepository } from "../src/repositories/orden-fabricacion.repository";
import { adminRepository } from "../src/repositories/admin.repository";

const sql = (i = 0) => (mockQuery.mock.calls[i][0] as string).replace(/\s+/g, " ");

beforeEach(() => {
  mockQuery.mockReset();
  mockQuery.mockResolvedValue({ rows: [{ total: "0" }], rowCount: 0 });
});

describe("reapertura de revisiones", () => {
  it("marcarRevisionAdmin reabre una revisión resuelta (limpia quién/cuándo/nota)", async () => {
    const db = { query: mockQuery };
    await pagoRepository.marcarRevisionAdmin(db, "p1", "refund_parcial_en_mp");
    expect(sql()).toContain(
      "revision_resuelta_por = NULL, revision_resuelta_en = NULL, revision_nota = NULL",
    );
    expect(sql()).toContain("SET revision_admin = true");
  });

  it("marcarEntregasVencidas reabre solo si pasó otro plazo completo desde la resolución", async () => {
    mockQuery.mockResolvedValue({ rows: [{ id: "o1" }] });
    await expect(ordenFabricacionRepository.marcarEntregasVencidas(7)).resolves.toEqual(["o1"]);
    expect(sql()).toContain(
      "NOT requiere_revision_admin OR (revision_resuelta_en IS NOT NULL AND revision_resuelta_en < now() - make_interval(days => $1))",
    );
    expect(sql()).toContain(
      "revision_resuelta_por = NULL, revision_resuelta_en = NULL, revision_nota = NULL",
    );
    expect(mockQuery.mock.calls[0][1]).toEqual([7]);
  });

  it("resolverRevision solo prospera sobre una revisión pendiente y nunca toca estado ni montos", async () => {
    const db = { query: mockQuery.mockResolvedValue({ rowCount: 1 }) };
    await expect(pagoRepository.resolverRevision(db, "p1", "a1", "nota")).resolves.toBe(true);
    expect(sql()).toContain("WHERE id = $1 AND revision_admin AND revision_resuelta_en IS NULL");
    expect(sql()).not.toMatch(/estado =|monto/);
  });
});

describe("adminRepository.listarCompras", () => {
  it("filtros parametrizados, búsqueda acotada con comodines escapados y orden por fecha", async () => {
    const desde = new Date("2026-11-01T00:00:00Z");
    await adminRepository.listarCompras(
      { estado: "pagada", tipo: "descarga", desde, q: "50%_x" },
      10,
      20,
    );
    const listado = sql(0);
    expect(listado).toContain("c.estado = $1 AND c.tipo = $2 AND c.fecha >= $3::timestamptz");
    expect(listado).toMatch(/uc\.email ILIKE \$4 ESCAPE E'\\\\'/);
    expect(listado).toContain("ORDER BY c.fecha DESC, c.id DESC LIMIT $5 OFFSET $6");
    expect(listado).not.toContain("raw");
    expect(mockQuery.mock.calls[0][1]).toEqual([
      "pagada",
      "descarga",
      desde,
      "%50\\%\\_x%",
      10,
      20,
    ]);
    // El COUNT usa los mismos filtros sin LIMIT/OFFSET.
    expect(mockQuery.mock.calls[1][1]).toEqual(["pagada", "descarga", desde, "%50\\%\\_x%"]);
  });
});
