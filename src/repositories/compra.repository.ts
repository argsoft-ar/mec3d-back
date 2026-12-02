import pool from "../config/db.config";
import { CompraRow, TipoCompra } from "../interfaces/pago.interface";
import {
  CompraOcultableRow,
  ESTADOS_COMPRA_OCULTABLES,
} from "../interfaces/compra.interface";
import { Db } from "../utils/transaction.util";

const COLUMNAS = `id, id_comprador, id_modelo, id_disenador, material_id, tipo, estado,
  monto_centavos, moneda, fecha, pagada_en, cancelada_en, entrega_confirmada,
  entregado_en, fondos_liberados, fondos_liberados_en`;

// Orden de fabricación que todavía requiere acción (impide ocultar la compra).
const ORDEN_ACTIVA_SQL = `EXISTS (
  SELECT 1 FROM ordenes_fabricacion o
  WHERE o.compra_id = c.id AND o.estado NOT IN ('cancelado', 'rechazado', 'completado')
)`;

export const compraRepository = {
  async create(
    data: {
      idComprador: string;
      idModelo: string;
      idDisenador: string;
      tipo: TipoCompra;
      montoCentavos: number | null;
      materialId?: number | null;
    },
    db: Db = pool,
  ): Promise<CompraRow> {
    const result = await db.query<CompraRow>(
      `INSERT INTO compras (id_comprador, id_modelo, id_disenador, tipo, monto_centavos, material_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING ${COLUMNAS};`,
      [
        data.idComprador,
        data.idModelo,
        data.idDisenador,
        data.tipo,
        data.montoCentavos,
        data.materialId ?? null,
      ],
    );
    return result.rows[0];
  },

  async getById(id: string, db: Db = pool): Promise<CompraRow | null> {
    const result = await db.query<CompraRow>(
      `SELECT ${COLUMNAS} FROM compras WHERE id = $1;`,
      [id],
    );
    return result.rows[0] ?? null;
  },

  // Primer lock de la jerarquía compra -> orden -> pago -> movimientos: toda transición
  // que toque más de una de esas tablas debe tomarlos en ese orden.
  async lockById(client: Db, id: string): Promise<CompraRow | null> {
    const result = await client.query<CompraRow>(
      `SELECT ${COLUMNAS} FROM compras WHERE id = $1 FOR UPDATE;`,
      [id],
    );
    return result.rows[0] ?? null;
  },

  // ¿Hay compras de fabricación sin resolver (pendiente_pago / pagada) sobre el diseño?
  async existeFabricacionEnCurso(
    disenoId: string,
    db: Db = pool,
  ): Promise<boolean> {
    const result = await db.query<{ existe: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM compras
         WHERE id_modelo = $1 AND tipo = 'fabricacion'
           AND estado IN ('pendiente_pago', 'pagada')
       ) AS existe;`,
      [disenoId],
    );
    return result.rows[0].existe;
  },

  // Serializa, dentro de la transacción del caller, la creación de descargas de un mismo
  // comprador + diseño (sin fila previa no hay nada que bloquear con FOR UPDATE).
  async lockCompraDescarga(
    db: Db,
    compradorId: string,
    disenoId: string,
  ): Promise<void> {
    await db.query(
      `SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2, 0));`,
      [compradorId, disenoId],
    );
  },

  // Descarga activa del comprador sobre el diseño: prioriza la cobrada sobre la pendiente.
  async getCompraDescargaExistente(
    compradorId: string,
    disenoId: string,
    db: Db = pool,
  ): Promise<CompraRow | null> {
    const result = await db.query<CompraRow>(
      `SELECT ${COLUMNAS} FROM compras
       WHERE id_comprador = $1 AND id_modelo = $2 AND tipo = 'descarga'
         AND estado IN ('pendiente_pago', 'pagada', 'completada')
       ORDER BY (estado <> 'pendiente_pago') DESC, fecha DESC
       LIMIT 1;`,
      [compradorId, disenoId],
    );
    return result.rows[0] ?? null;
  },

  async getMisCompras(compradorId: string) {
    const query = `
      SELECT
        c.id, c.id_comprador, c.id_modelo, c.id_disenador, c.tipo, c.estado,
        c.monto_centavos, c.moneda, c.fecha, c.pagada_en, c.material_id,
        c.entrega_confirmada, c.entregado_en, c.fondos_liberados, c.fondos_liberados_en,
        d.titulo AS diseno_titulo, d.imagen_url AS diseno_imagen_url,
        d.formato AS diseno_formato,
        m.nombre AS material_nombre,
        orden.id AS orden_fabricacion_id, orden.estado AS orden_fabricacion_estado
      FROM compras c
      JOIN disenos d ON d.id = c.id_modelo
      LEFT JOIN materiales m ON m.id = c.material_id
      LEFT JOIN LATERAL (
        SELECT id, estado FROM ordenes_fabricacion
        WHERE compra_id = c.id AND estado IN ('trato_cerrado', 'confirmada', 'en_disputa', 'completado')
        ORDER BY creado_en DESC
        LIMIT 1
      ) orden ON true
      WHERE c.id_comprador = $1 AND c.estado <> 'cancelada' AND c.oculta_en IS NULL
      ORDER BY c.fecha DESC;
    `;
    const result = await pool.query(query, [compradorId]);
    return result.rows;
  },

  // Oculta la compra de "Mis compras" con un único UPDATE guardado (dueño + estado ocultable +
  // sin orden activa + no oculta todavía): sin ventana entre chequeo y escritura. true si la ocultó.
  async ocultar(compraId: string, compradorId: string): Promise<boolean> {
    const result = await pool.query(
      `UPDATE compras c SET oculta_en = now()
       WHERE c.id = $1 AND c.id_comprador = $2
         AND c.oculta_en IS NULL
         AND c.estado = ANY($3::text[])
         AND NOT ${ORDEN_ACTIVA_SQL}
       RETURNING c.id;`,
      [compraId, compradorId, ESTADOS_COMPRA_OCULTABLES],
    );
    return (result.rowCount ?? 0) > 0;
  },

  // Diagnóstico cuando ocultar() no afectó filas: null si no existe o no es del comprador.
  async getParaOcultar(
    compraId: string,
    compradorId: string,
  ): Promise<CompraOcultableRow | null> {
    const result = await pool.query<CompraOcultableRow>(
      `SELECT c.estado, c.oculta_en, ${ORDEN_ACTIVA_SQL} AS orden_activa
       FROM compras c
       WHERE c.id = $1 AND c.id_comprador = $2;`,
      [compraId, compradorId],
    );
    return result.rows[0] ?? null;
  },

  // El archivo debe seguir siendo descargable por el comprador aunque el diseño haya
  // sido soft-deleteado (una compra ya pagada no puede perder el acceso), por eso esta
  // consulta NO filtra por disenos.eliminado_en.
  async getArchivoParaDescarga(compraId: string) {
    const result = await pool.query<{
      id_comprador: string;
      tipo: TipoCompra;
      estado: CompraRow["estado"];
      archivo_url: string;
    }>(
      `SELECT c.id_comprador, c.tipo, c.estado, d.archivo_url
       FROM compras c
       JOIN disenos d ON d.id = c.id_modelo
       WHERE c.id = $1;`,
      [compraId],
    );
    return result.rows[0] ?? null;
  },

  // Fija el monto de una compra de fabricación al cerrarse el trato.
  async setMontoFabricacion(
    db: Db,
    id: string,
    montoCentavos: number,
  ): Promise<boolean> {
    const result = await db.query(
      `UPDATE compras SET monto_centavos = $2
       WHERE id = $1 AND tipo = 'fabricacion' AND estado = 'pendiente_pago';`,
      [id, montoCentavos],
    );
    return result.rowCount === 1;
  },

  async setMontoDescargaPendiente(
    db: Db,
    id: string,
    montoCentavos: number,
  ): Promise<CompraRow | null> {
    const result = await db.query<CompraRow>(
      `UPDATE compras SET monto_centavos = $2
       WHERE id = $1 AND tipo = 'descarga' AND estado = 'pendiente_pago'
       RETURNING ${COLUMNAS};`,
      [id, montoCentavos],
    );
    return result.rows[0] ?? null;
  },

  async marcarPagada(db: Db, id: string): Promise<boolean> {
    const result = await db.query(
      `UPDATE compras SET estado = 'pagada', pagada_en = now()
       WHERE id = $1 AND estado = 'pendiente_pago';`,
      [id],
    );
    return result.rowCount === 1;
  },

  // pagada -> completada con los fondos liberados (descarga directa o doble confirmación).
  async completar(
    db: Db,
    id: string,
    opts: { entrega: boolean },
  ): Promise<boolean> {
    const result = await db.query(
      `UPDATE compras
       SET estado = 'completada',
           fondos_liberados = true, fondos_liberados_en = now(),
           entrega_confirmada = entrega_confirmada OR $2,
           entregado_en = CASE WHEN $2 THEN now() ELSE entregado_en END
       WHERE id = $1 AND estado = 'pagada';`,
      [id, opts.entrega],
    );
    return result.rowCount === 1;
  },

  // Con un pago aprobado, 'cancelada' equivale a "reembolso pendiente" (ver pagos).
  async cancelar(db: Db, id: string): Promise<boolean> {
    const result = await db.query(
      `UPDATE compras SET estado = 'cancelada', cancelada_en = now()
       WHERE id = $1 AND estado IN ('pendiente_pago', 'pagada');`,
      [id],
    );
    return result.rowCount === 1;
  },

  async marcarReembolsada(db: Db, id: string): Promise<boolean> {
    const result = await db.query(
      `UPDATE compras SET estado = 'reembolsada'
       WHERE id = $1 AND estado IN ('pagada', 'completada', 'cancelada');`,
      [id],
    );
    return result.rowCount === 1;
  },
};
