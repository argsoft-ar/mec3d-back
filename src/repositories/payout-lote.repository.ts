import pool from "../config/db.config";
import { PayoutLoteRow } from "../interfaces/admin.interface";
import { Db } from "../utils/transaction.util";

const SELECT_LOTE = `
  SELECT l.id, l.usuario_id, u.email AS usuario_email, u.username AS usuario_username,
         l.referencia, l.destino, l.monto_total_centavos, l.cantidad, l.admin_id,
         a.email AS admin_email, l.creado_en
  FROM payout_lotes l
  JOIN usuarios u ON u.id = l.usuario_id
  JOIN usuarios a ON a.id = l.admin_id`;

export const payoutLoteRepository = {
  async getPorReferencia(db: Db, referencia: string): Promise<PayoutLoteRow | null> {
    const result = await db.query<PayoutLoteRow>(
      `${SELECT_LOTE} WHERE l.referencia = $1;`,
      [referencia],
    );
    return result.rows[0] ?? null;
  },

  async getById(id: string, db: Db = pool): Promise<PayoutLoteRow | null> {
    const result = await db.query<PayoutLoteRow>(
      `${SELECT_LOTE} WHERE l.id = $1;`,
      [id],
    );
    return result.rows[0] ?? null;
  },

  async existeReferencia(db: Db, referencia: string): Promise<boolean> {
    const result = await db.query(
      `SELECT 1 FROM payout_lotes WHERE referencia = $1;`,
      [referencia],
    );
    return (result.rowCount ?? 0) > 0;
  },

  // Falla con 23505 (uq_payout_lote_referencia) si otra transacción registró la misma referencia.
  async insertar(
    db: Db,
    data: {
      usuarioId: string;
      referencia: string;
      destino: string;
      montoTotalCentavos: number;
      cantidad: number;
      adminId: string;
    },
  ): Promise<string> {
    const result = await db.query<{ id: string }>(
      `INSERT INTO payout_lotes (usuario_id, referencia, destino, monto_total_centavos, cantidad, admin_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id;`,
      [
        data.usuarioId,
        data.referencia,
        data.destino,
        data.montoTotalCentavos,
        data.cantidad,
        data.adminId,
      ],
    );
    return result.rows[0].id;
  },
};
