import pool from "../config/db.config";
import {
  CompraAdminDetalleRow,
  CompraAdminRow,
  FiltrosComprasAdmin,
  MovimientoAdminRow,
  ResumenAdminRow,
} from "../interfaces/admin.interface";
import { CUENTA_COOLDOWN_HORAS } from "../utils/policy.util";
import { escaparLike, LIKE_ESCAPE_SQL } from "../utils/texto.util";

// Joins comunes del listado/detalle de compras: comprador, diseñador (snapshot), diseño,
// último intento de pago y la orden con trato cerrado (o más avanzada; a lo sumo una).
const FROM_COMPRAS = `
  FROM compras c
  JOIN usuarios uc ON uc.id = c.id_comprador
  JOIN usuarios ud ON ud.id = c.id_disenador
  JOIN disenos d ON d.id = c.id_modelo`;

const SELECT_COMPRA = `
  SELECT c.id, c.fecha, c.tipo, c.estado, c.monto_centavos, c.moneda,
         uc.id AS comprador_id, uc.email AS comprador_email,
         ud.id AS disenador_id, ud.email AS disenador_email, ud.username AS disenador_username,
         d.id AS diseno_id, d.titulo AS diseno_titulo,
         up.id AS ultimo_pago_id, up.estado AS ultimo_pago_estado,
         oa.id AS orden_id, oa.estado AS orden_estado,
         oa.fabricante_id, uf.email AS fabricante_email`;

const LATERALES_COMPRA = `
  LEFT JOIN LATERAL (
    SELECT p.id, p.estado FROM pagos p
    WHERE p.compra_id = c.id
    ORDER BY p.creado_en DESC, p.id DESC
    LIMIT 1
  ) up ON true
  LEFT JOIN LATERAL (
    SELECT o.id, o.estado, o.fabricante_id FROM ordenes_fabricacion o
    WHERE o.compra_id = c.id
      AND o.estado IN ('trato_cerrado', 'confirmada', 'en_disputa', 'completado')
    ORDER BY o.creado_en DESC
    LIMIT 1
  ) oa ON true
  LEFT JOIN usuarios uf ON uf.id = oa.fabricante_id`;

// WHERE del listado admin. Los valores van siempre como parámetros ($n).
function filtrosCompras(filtros: FiltrosComprasAdmin): {
  where: string;
  valores: unknown[];
} {
  const condiciones: string[] = [];
  const valores: unknown[] = [];
  const param = (valor: unknown) => {
    valores.push(valor);
    return `$${valores.length}`;
  };
  if (filtros.estado) condiciones.push(`c.estado = ${param(filtros.estado)}`);
  if (filtros.tipo) condiciones.push(`c.tipo = ${param(filtros.tipo)}`);
  // compras.fecha es TIMESTAMP sin zona (now() en la zona de la sesión): la comparación contra
  // timestamptz la interpreta en esa misma zona, igual que al insertarse.
  if (filtros.desde) {
    condiciones.push(`c.fecha >= ${param(filtros.desde)}::timestamptz`);
  }
  if (filtros.hasta) {
    condiciones.push(`c.fecha <= ${param(filtros.hasta)}::timestamptz`);
  }
  if (filtros.q) {
    const patron = param(`%${escaparLike(filtros.q)}%`);
    const like = (col: string) =>
      `${col} ILIKE ${patron} ESCAPE ${LIKE_ESCAPE_SQL}`;
    condiciones.push(
      `(${like("uc.email")} OR ${like("ud.email")} OR ${like("ud.username")} OR ${like("d.titulo")})`,
    );
  }
  return {
    where: condiciones.length ? `WHERE ${condiciones.join(" AND ")}` : "",
    valores,
  };
}

export const adminRepository = {
  // KPIs en una sola pasada por tabla. El escrow retenido se toma de la fila 'retencion'
  // (el desglose suma lo mismo; sumar todo lo 'retenido' lo duplicaría).
  async resumen(): Promise<ResumenAdminRow> {
    const result = await pool.query<ResumenAdminRow>(
      `SELECT
         (SELECT COALESCE(SUM(monto_centavos), 0) FROM pagos WHERE estado = 'aprobado') AS total_cobrado,
         (SELECT COUNT(*) FROM pagos WHERE estado = 'aprobado') AS pagos_aprobados,
         m.comisiones, m.retenido, m.pendiente_payout, m.pendiente_payout_pagable, m.pagado,
         (SELECT COUNT(*) FROM ordenes_fabricacion WHERE estado = 'en_disputa') AS disputas_abiertas,
         (SELECT COUNT(*) FROM pagos WHERE reembolso_pendiente AND estado = 'aprobado') AS reembolsos_pendientes,
         (SELECT COUNT(*) FROM pagos
            WHERE revision_admin AND revision_resuelta_en IS NULL) AS pagos_en_revision,
         (SELECT COUNT(*) FROM ordenes_fabricacion
            WHERE requiere_revision_admin AND revision_resuelta_en IS NULL) AS ordenes_en_revision
       FROM (
         SELECT
           COALESCE(SUM(mv.monto_centavos) FILTER (
             WHERE mv.tipo = 'comision_plataforma' AND mv.estado <> 'reembolsado'), 0) AS comisiones,
           COALESCE(SUM(mv.monto_centavos) FILTER (
             WHERE mv.tipo = 'retencion' AND mv.estado = 'retenido'), 0) AS retenido,
           COALESCE(SUM(mv.monto_centavos) FILTER (
             WHERE mv.estado = 'pendiente_payout'), 0) AS pendiente_payout,
           COALESCE(SUM(mv.monto_centavos) FILTER (
             WHERE mv.estado = 'pendiente_payout'
               AND (mv.liberable_desde IS NULL OR mv.liberable_desde <= now())
               AND u.cuenta_mercadopago IS NOT NULL
               AND (u.cuenta_mercadopago_actualizada_en IS NULL
                    OR u.cuenta_mercadopago_actualizada_en <= now() - make_interval(hours => $1))
           ), 0) AS pendiente_payout_pagable,
           COALESCE(SUM(mv.monto_centavos) FILTER (WHERE mv.estado = 'pagado'), 0) AS pagado
         FROM movimientos mv
         LEFT JOIN usuarios u ON u.id = mv.usuario_id
       ) m;`,
      [CUENTA_COOLDOWN_HORAS],
    );
    return result.rows[0];
  },

  async listarCompras(
    filtros: FiltrosComprasAdmin,
    limit: number,
    offset: number,
  ): Promise<{ rows: CompraAdminRow[]; total: number }> {
    const { where, valores } = filtrosCompras(filtros);
    const n = valores.length;
    const [rows, total] = await Promise.all([
      pool.query<CompraAdminRow>(
        `${SELECT_COMPRA}
         ${FROM_COMPRAS}
         ${LATERALES_COMPRA}
         ${where}
         ORDER BY c.fecha DESC, c.id DESC
         LIMIT $${n + 1} OFFSET $${n + 2};`,
        [...valores, limit, offset],
      ),
      pool.query<{ total: string }>(
        `SELECT COUNT(*) AS total ${FROM_COMPRAS} ${where};`,
        valores,
      ),
    ]);
    return { rows: rows.rows, total: Number(total.rows[0].total) };
  },

  async getCompra(id: string): Promise<CompraAdminDetalleRow | null> {
    const result = await pool.query<CompraAdminDetalleRow>(
      `${SELECT_COMPRA},
              mat.nombre AS material_nombre, c.pagada_en, c.cancelada_en,
              c.entrega_confirmada, c.entregado_en, c.fondos_liberados, c.fondos_liberados_en
       ${FROM_COMPRAS}
       LEFT JOIN materiales mat ON mat.id = c.material_id
       ${LATERALES_COMPRA}
       WHERE c.id = $1;`,
      [id],
    );
    return result.rows[0] ?? null;
  },

  async listarMovimientosDeCompra(
    compraId: string,
  ): Promise<MovimientoAdminRow[]> {
    const result = await pool.query<MovimientoAdminRow>(
      `SELECT m.id, m.pago_id, m.orden_id, m.usuario_id, u.email AS usuario_email, m.tipo,
              m.monto_centavos, m.estado, m.payout_referencia, m.payout_destino,
              m.payout_admin_id, a.email AS payout_admin_email, m.payout_lote_id,
              m.liberado_en, m.liberable_desde, m.pagado_en, m.creado_en
       FROM movimientos m
       LEFT JOIN usuarios u ON u.id = m.usuario_id
       LEFT JOIN usuarios a ON a.id = m.payout_admin_id
       WHERE m.compra_id = $1
       ORDER BY m.creado_en ASC, m.id;`,
      [compraId],
    );
    return result.rows;
  },
};
