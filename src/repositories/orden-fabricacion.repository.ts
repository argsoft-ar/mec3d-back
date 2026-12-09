import pool from "../config/db.config";
import {
  EstadoRevisionFiltro,
  OrdenAdminRow,
  RevisionOrdenRow,
} from "../interfaces/admin.interface";
import { Db } from "../utils/transaction.util";

// Parámetros de getFabricantesSugeridos (agrupados en un objeto).
export interface FabricantesSugeridosParams {
  tecnologiaId: number;
  materialIds: number[];
  zonaId: number | null;
  provinciaPrefix: string | null;
  excluirUsuarioId: string;
  limit: number;
  offset: number;
  zonas: {
    provincias: string[];
    departamentos: string[];
    localidadesCensales: string[];
    localidadesGeoref: string[];
  };
}

// Fila de revisión para el panel admin: orden + compra + emails involucrados.
const SELECT_REVISION_ORDEN = `
  SELECT o.id, o.compra_id, o.estado, o.precio_acordado, o.revision_motivo, o.revision_desde,
         o.confirmada_en, o.revision_resuelta_por, ra.email AS revision_resuelta_por_email,
         o.revision_resuelta_en, o.revision_nota,
         c.estado AS compra_estado, c.monto_centavos AS compra_monto_centavos,
         c.id_comprador AS comprador_id, uc.email AS comprador_email,
         o.fabricante_id, uf.email AS fabricante_email
  FROM ordenes_fabricacion o
  JOIN compras c ON c.id = o.compra_id
  JOIN usuarios uc ON uc.id = c.id_comprador
  JOIN usuarios uf ON uf.id = o.fabricante_id
  LEFT JOIN usuarios ra ON ra.id = o.revision_resuelta_por`;

const FILTRO_REVISION_ORDEN: Record<EstadoRevisionFiltro, string> = {
  pendientes: "o.requiere_revision_admin AND o.revision_resuelta_en IS NULL",
  resueltas: "o.requiere_revision_admin AND o.revision_resuelta_en IS NOT NULL",
};

// Fragmento compartido de compatibilidad; asume $1 = tecnologiaId (int) y
// $2 = materialIds (int[]) y el alias `u` sobre usuarios.
const FABRICANTE_COMPATIBLE_SQL = `
  EXISTS (
    SELECT 1 FROM fabricante_tecnologias ft
    WHERE ft.fabricante_id = u.id AND ft.disponible = true AND ft.tecnologia_id = $1::int
  )
  AND EXISTS (
    SELECT 1 FROM fabricante_materiales fm
    WHERE fm.fabricante_id = u.id AND fm.disponible = true
      AND fm.material_id = ANY($2::int[])
  )`;

export const ordenFabricacionRepository = {
  async createOne(compraId: string, fabricanteId: string, db: Db = pool) {
    const query = `
      INSERT INTO ordenes_fabricacion (compra_id, fabricante_id)
      VALUES ($1, $2)
      RETURNING id, compra_id, fabricante_id, estado, precio_acordado,
                precio_propuesto_comprador, precio_propuesto_fabricante,
                cerrado_por_comprador, cerrado_por_fabricante, cerrado_en, creado_en,
                codigo_entrega_generado_en, entrega_confirmada, entregado_en;
    `;
    const result = await db.query(query, [compraId, fabricanteId]);
    return result.rows[0];
  },

  // Regla de negocio: un mismo fabricante no puede tener más de una orden/conversación
  // activa con el mismo comprador para la misma compra. "Activa" excluye canceladas y
  // rechazadas, que sí permiten volver a solicitar fabricación desde cero.
  async getActivaPorCompradorYFabricante(
    compradorId: string,
    fabricanteId: string,
    disenoId: string,
    compraId: string,
    db: Db = pool,
  ) {
    const query = `
      SELECT o.*, c.id_comprador
      FROM ordenes_fabricacion o
      JOIN compras c ON c.id = o.compra_id
      WHERE c.id_comprador = $1 AND o.fabricante_id = $2 AND c.id_modelo = $3
        AND o.compra_id = $4
        AND o.estado NOT IN ('cancelado', 'rechazado')
      ORDER BY o.creado_en DESC
      LIMIT 1;
    `;
    const result = await db.query(query, [
      compradorId,
      fabricanteId,
      disenoId,
      compraId,
    ]);
    return result.rows[0] ?? null;
  },

  // ¿Hay órdenes de fabricación activas (ni canceladas, rechazadas ni completadas) sobre el diseño?
  async existeActivaPorDiseno(
    disenoId: string,
    db: Db = pool,
  ): Promise<boolean> {
    const result = await db.query<{ existe: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM ordenes_fabricacion o
         JOIN compras c ON c.id = o.compra_id
         WHERE c.id_modelo = $1
           AND o.estado NOT IN ('cancelado', 'rechazado', 'completado')
       ) AS existe;`,
      [disenoId],
    );
    return result.rows[0].existe;
  },

  // Se trae id_comprador de la compra asociada para poder resolver el rol del
  // solicitante (comprador o fabricante) sin un join extra en cada consumidor.
  async getById(id: string, db: Db = pool) {
    const query = `
      SELECT o.*, c.id_comprador, c.estado AS compra_estado
      FROM ordenes_fabricacion o
      JOIN compras c ON c.id = o.compra_id
      WHERE o.id = $1;
    `;
    const result = await db.query(query, [id]);
    return result.rows[0] ?? null;
  },

  // Segundo lock de la jerarquía compra -> orden -> pago: la compra ya debe estar bloqueada.
  async lockById(db: Db, id: string) {
    const query = `
      SELECT o.*, c.id_comprador, c.estado AS compra_estado
      FROM ordenes_fabricacion o
      JOIN compras c ON c.id = o.compra_id
      WHERE o.id = $1
      FOR UPDATE OF o;
    `;
    const result = await db.query(query, [id]);
    return result.rows[0] ?? null;
  },

  // Orden con trato cerrado (o más avanzada) de una compra: la que respalda el pago.
  async lockCerradaPorCompra(db: Db, compraId: string) {
    const query = `
      SELECT o.*
      FROM ordenes_fabricacion o
      WHERE o.compra_id = $1 AND o.estado IN ('trato_cerrado', 'confirmada', 'en_disputa', 'completado')
      FOR UPDATE;
    `;
    const result = await db.query(query, [compraId]);
    return result.rows[0] ?? null;
  },

  // Guard atómico: solo se propone precio mientras la orden está abierta.
  async proponerPrecio(
    id: string,
    role: "comprador" | "fabricante",
    precio: number,
    db: Db = pool,
  ) {
    const columnaPrecio =
      role === "comprador"
        ? "precio_propuesto_comprador"
        : "precio_propuesto_fabricante";
    const columnaCerrado =
      role === "comprador" ? "cerrado_por_comprador" : "cerrado_por_fabricante";
    // Proponer un precio nuevo invalida la confirmación de cierre previa de esa parte:
    // evita cerrar el trato con un monto viejo si el usuario cambió su propuesta.
    const query = `
      UPDATE ordenes_fabricacion
      SET ${columnaPrecio} = $1, ${columnaCerrado} = false,
          estado = CASE WHEN estado = 'solicitado' THEN 'en_negociacion' ELSE estado END
      WHERE id = $2 AND estado IN ('solicitado', 'en_negociacion')
      RETURNING *;
    `;
    const result = await db.query(query, [precio, id]);
    return result.rows[0] ?? null;
  },

  // El comprador acepta el presupuesto vigente del fabricante: cierra el trato en un solo paso.
  // Guard atómico (estado abierto + mismo precio propuesto): si el fabricante cambió la
  // propuesta o hubo un cierre concurrente, devuelve null. Ambos flags quedan en true por
  // consistencia con los datos históricos de doble confirmación.
  async aceptarPresupuesto(
    id: string,
    precioFabricante: string | number,
    db: Db = pool,
  ) {
    const query = `
      UPDATE ordenes_fabricacion
      SET estado = 'trato_cerrado', precio_acordado = precio_propuesto_fabricante,
          cerrado_por_comprador = true, cerrado_por_fabricante = true, cerrado_en = now()
      WHERE id = $1 AND estado IN ('solicitado', 'en_negociacion')
        AND precio_propuesto_fabricante = $2::numeric
      RETURNING *;
    `;
    const result = await db.query(query, [id, precioFabricante]);
    return result.rows[0] ?? null;
  },

  // El comprador eligió un fabricante: las demás órdenes abiertas de la misma compra se cancelan.
  // Devuelve cuántas se cancelaron (puede ser 0 si no había hermanas abiertas).
  async cancelarHermanas(
    compraId: string,
    ordenGanadoraId: string,
    db: Db = pool,
  ): Promise<number> {
    const query = `
      UPDATE ordenes_fabricacion
      SET estado = 'cancelado'
      WHERE compra_id = $1 AND id != $2
        AND estado IN ('solicitado', 'en_negociacion');
    `;
    const result = await db.query(query, [compraId, ordenGanadoraId]);
    return result.rowCount ?? 0;
  },

  // Guarda el HMAC del código vigente y reinicia el contador de intentos fallidos: cada
  // código nuevo invalida al anterior y desbloquea la orden.
  async guardarCodigoEntrega(id: string, codigoHash: string, db: Db = pool) {
    const query = `
      UPDATE ordenes_fabricacion
      SET codigo_entrega_hash = $1, codigo_entrega_generado_en = now(), intentos_codigo = 0
      WHERE id = $2 AND estado IN ('trato_cerrado', 'confirmada')
      RETURNING id;
    `;
    const result = await db.query(query, [codigoHash, id]);
    return result.rows[0] ?? null;
  },

  // Reserva atómica de un intento de validación: solo prospera mientras queden intentos, de
  // modo que ni siquiera requests concurrentes pueden superar el máximo. Devuelve el
  // número de intentos consumidos o null si la orden está bloqueada o ya no está 'confirmada'.
  async reservarIntentoCodigo(
    id: string,
    maxIntentos: number,
    db: Db = pool,
  ): Promise<number | null> {
    const query = `
      UPDATE ordenes_fabricacion
      SET intentos_codigo = intentos_codigo + 1
      WHERE id = $1 AND estado = 'confirmada' AND intentos_codigo < $2
      RETURNING intentos_codigo;
    `;
    const result = await db.query<{ intentos_codigo: number }>(query, [
      id,
      maxIntentos,
    ]);
    return result.rows[0]?.intentos_codigo ?? null;
  },

  // Cancelación antes del cierre: no se puede cancelar una orden ya declarada recibida
  // ('confirmada'), en disputa, completada, rechazada o cancelada.
  async cancelar(db: Db, id: string) {
    const query = `
      UPDATE ordenes_fabricacion
      SET estado = 'cancelado'
      WHERE id = $1 AND estado IN ('solicitado', 'en_negociacion', 'trato_cerrado')
      RETURNING *;
    `;
    const result = await db.query(query, [id]);
    return result.rows[0] ?? null;
  },

  // Cierre del chat durante la negociación: el comprador cancela, el fabricante rechaza.
  // Guard atómico: solo prospera con la orden todavía abierta (sin trato cerrado ni pago).
  async cerrarPorChat(
    db: Db,
    id: string,
    estado: "cancelado" | "rechazado",
  ) {
    const query = `
      UPDATE ordenes_fabricacion
      SET estado = $2
      WHERE id = $1 AND estado IN ('solicitado', 'en_negociacion')
      RETURNING *;
    `;
    const result = await db.query(query, [id, estado]);
    return result.rows[0] ?? null;
  },

  // Cancelación de la compra por el comprador (sin pago): cancela todas sus órdenes abiertas.
  async cancelarAbiertasPorCompra(
    db: Db,
    compraId: string,
  ): Promise<{ id: string; fabricante_id: string }[]> {
    const result = await db.query<{ id: string; fabricante_id: string }>(
      `UPDATE ordenes_fabricacion
       SET estado = 'cancelado'
       WHERE compra_id = $1 AND estado IN ('solicitado', 'en_negociacion', 'trato_cerrado')
       RETURNING id, fabricante_id;`,
      [compraId],
    );
    return result.rows;
  },

  // Reembolso iniciado en MP: la orden en curso deja de ser válida.
  async cancelarCerradaPorCompra(db: Db, compraId: string): Promise<number> {
    const query = `
      UPDATE ordenes_fabricacion
      SET estado = 'cancelado'
      WHERE compra_id = $1 AND estado IN ('trato_cerrado', 'confirmada', 'en_disputa');
    `;
    const result = await db.query(query, [compraId]);
    return result.rowCount ?? 0;
  },

  // Guard atomico (WHERE estado = 'trato_cerrado'): el comprador declara la entrega
  // una sola vez; la orden queda "confirmada" a la espera de que el fabricante valide
  // el código.
  async declararEntrega(id: string, db: Db = pool) {
    const query = `
      UPDATE ordenes_fabricacion
      SET estado = 'confirmada', confirmada_en = now()
      WHERE id = $1 AND estado = 'trato_cerrado'
      RETURNING *;
    `;
    const result = await db.query(query, [id]);
    return result.rows[0] ?? null;
  },

  // Guard atomico (WHERE estado = 'confirmada'): el fabricante solo puede finalizar
  // la entrega despues de que el comprador la haya declarado.
  async confirmarEntrega(id: string, db: Db = pool) {
    const query = `
      UPDATE ordenes_fabricacion
      SET estado = 'completado', entrega_confirmada = true, entregado_en = now()
      WHERE id = $1 AND estado = 'confirmada'
      RETURNING *;
    `;
    const result = await db.query(query, [id]);
    return result.rows[0] ?? null;
  },

  // ── Disputas ─────────────────────────────────────────────────────────────
  // El comprador congela los fondos: mientras la orden está 'en_disputa' no se puede confirmar
  // la entrega, cancelar ni descargar el archivo.
  async abrirDisputa(db: Db, id: string, compradorId: string, motivo: string) {
    const result = await db.query(
      `UPDATE ordenes_fabricacion
       SET estado = 'en_disputa', disputa_motivo = $3, disputa_abierta_por = $2,
           disputa_abierta_en = now()
       WHERE id = $1 AND estado IN ('confirmada', 'trato_cerrado')
       RETURNING *;`,
      [id, compradorId, motivo],
    );
    return result.rows[0] ?? null;
  },

  // liberar_fabricante -> 'completado' (el admin certifica la entrega);
  // reembolsar_comprador -> 'cancelado'. Guard: solo prospera una vez (estado 'en_disputa').
  async resolverDisputa(
    db: Db,
    id: string,
    data: {
      resolucion: "liberar_fabricante" | "reembolsar_comprador";
      adminId: string;
      nota: string;
    },
  ) {
    const result = await db.query(
      `UPDATE ordenes_fabricacion
       SET estado = CASE WHEN $2::text = 'liberar_fabricante' THEN 'completado' ELSE 'cancelado' END,
           entrega_confirmada = entrega_confirmada OR $2::text = 'liberar_fabricante',
           entregado_en = CASE WHEN $2::text = 'liberar_fabricante' THEN now() ELSE entregado_en END,
           disputa_resolucion = $2, disputa_resuelta_por = $3, disputa_resuelta_en = now(),
           disputa_nota = $4
       WHERE id = $1 AND estado = 'en_disputa'
       RETURNING *;`,
      [id, data.resolucion, data.adminId, data.nota],
    );
    return result.rows[0] ?? null;
  },

  async listarDisputas(
    estado: "abiertas" | "resueltas",
    limit: number,
    offset: number,
  ) {
    const filtro =
      estado === "abiertas"
        ? "o.estado = 'en_disputa'"
        : "o.disputa_resolucion IS NOT NULL";
    const [rows, total] = await Promise.all([
      pool.query(
        `SELECT o.id, o.compra_id, o.fabricante_id, o.estado, o.disputa_motivo,
                o.disputa_abierta_por, o.disputa_abierta_en, o.disputa_resolucion,
                o.disputa_resuelta_por, o.disputa_resuelta_en, o.disputa_nota,
                c.id_comprador, c.monto_centavos, c.estado AS compra_estado,
                uc.email AS comprador_email, uf.email AS fabricante_email,
                ra.email AS disputa_resuelta_por_email
         FROM ordenes_fabricacion o
         JOIN compras c ON c.id = o.compra_id
         JOIN usuarios uc ON uc.id = c.id_comprador
         JOIN usuarios uf ON uf.id = o.fabricante_id
         LEFT JOIN usuarios ra ON ra.id = o.disputa_resuelta_por
         WHERE ${filtro}
         ORDER BY o.disputa_abierta_en ASC, o.id
         LIMIT $1 OFFSET $2;`,
        [limit, offset],
      ),
      pool.query<{ total: string }>(
        `SELECT COUNT(*) AS total FROM ordenes_fabricacion o WHERE ${filtro};`,
      ),
    ]);
    return { rows: rows.rows, total: Number(total.rows[0].total) };
  },

  // Órdenes 'confirmada' que superaron el plazo de entrega: se marcan para revisión de un
  // admin. Es solo un flag: nunca libera fondos ni cambia el estado de la orden.
  // Si un admin ya la había revisado y la orden sigue sin completarse otro plazo completo
  // contado desde la resolución, la revisión se REABRE (se limpian quién/cuándo/nota).
  async marcarEntregasVencidas(timeoutDias: number): Promise<string[]> {
    const result = await pool.query<{ id: string }>(
      `UPDATE ordenes_fabricacion
       SET requiere_revision_admin = true, revision_motivo = 'entrega_vencida',
           revision_desde = now(),
           revision_resuelta_por = NULL, revision_resuelta_en = NULL, revision_nota = NULL
       WHERE estado = 'confirmada'
         AND COALESCE(confirmada_en, cerrado_en, creado_en) < now() - make_interval(days => $1)
         AND (
           NOT requiere_revision_admin
           OR (revision_resuelta_en IS NOT NULL
               AND revision_resuelta_en < now() - make_interval(days => $1))
         )
       RETURNING id;`,
      [timeoutDias],
    );
    return result.rows.map((r) => r.id);
  },

  // ── Revisiones (panel admin) ─────────────────────────────────────────────
  async listarRevisiones(
    estado: EstadoRevisionFiltro,
    limit: number,
    offset: number,
  ): Promise<{ rows: RevisionOrdenRow[]; total: number }> {
    const filtro = FILTRO_REVISION_ORDEN[estado];
    const orden =
      estado === "pendientes"
        ? "o.revision_desde ASC NULLS LAST, o.id"
        : "o.revision_resuelta_en DESC, o.id";
    const [rows, total] = await Promise.all([
      pool.query<RevisionOrdenRow>(
        `${SELECT_REVISION_ORDEN}
         WHERE ${filtro}
         ORDER BY ${orden}
         LIMIT $1 OFFSET $2;`,
        [limit, offset],
      ),
      pool.query<{ total: string }>(
        `SELECT COUNT(*) AS total FROM ordenes_fabricacion o WHERE ${filtro};`,
      ),
    ]);
    return { rows: rows.rows, total: Number(total.rows[0].total) };
  },

  async getRevision(id: string, db: Db = pool): Promise<RevisionOrdenRow | null> {
    const result = await db.query<RevisionOrdenRow>(
      `${SELECT_REVISION_ORDEN} WHERE o.id = $1;`,
      [id],
    );
    return result.rows[0] ?? null;
  },

  // Solo marca la revisión como resuelta (auditoría); nunca cambia el estado ni mueve fondos.
  async resolverRevision(
    db: Db,
    id: string,
    adminId: string,
    nota: string,
  ): Promise<boolean> {
    const result = await db.query(
      `UPDATE ordenes_fabricacion
       SET revision_resuelta_por = $2, revision_resuelta_en = now(), revision_nota = $3
       WHERE id = $1 AND requiere_revision_admin AND revision_resuelta_en IS NULL;`,
      [id, adminId, nota],
    );
    return result.rowCount === 1;
  },

  // Todas las órdenes de una compra para el detalle admin (con emails de los involucrados).
  async listarPorCompraAdmin(compraId: string): Promise<OrdenAdminRow[]> {
    const result = await pool.query<OrdenAdminRow>(
      `SELECT o.id, o.estado, o.fabricante_id, uf.email AS fabricante_email,
              o.precio_acordado, o.creado_en, o.cerrado_en, o.confirmada_en, o.entregado_en,
              o.disputa_motivo, o.disputa_abierta_por, da.email AS disputa_abierta_por_email,
              o.disputa_abierta_en, o.disputa_resolucion, o.disputa_resuelta_por,
              dr.email AS disputa_resuelta_por_email, o.disputa_resuelta_en, o.disputa_nota,
              o.requiere_revision_admin, o.revision_motivo, o.revision_desde,
              o.revision_resuelta_por, rr.email AS revision_resuelta_por_email,
              o.revision_resuelta_en, o.revision_nota
       FROM ordenes_fabricacion o
       JOIN usuarios uf ON uf.id = o.fabricante_id
       LEFT JOIN usuarios da ON da.id = o.disputa_abierta_por
       LEFT JOIN usuarios dr ON dr.id = o.disputa_resuelta_por
       LEFT JOIN usuarios rr ON rr.id = o.revision_resuelta_por
       WHERE o.compra_id = $1
       ORDER BY o.creado_en ASC, o.id;`,
      [compraId],
    );
    return result.rows;
  },

  // 'completado' se excluye a propósito: la orden entregada se oculta de "mis
  // solicitudes" del fabricante pero la fila persiste intacta en la base.
  async getMisSolicitudes(fabricanteId: string) {
    const query = `
      SELECT o.*, c.id_comprador, c.id_modelo, c.estado AS compra_estado,
             d.titulo AS producto_titulo,
             conv.id AS conversacion_id
      FROM ordenes_fabricacion o
      JOIN compras c ON c.id = o.compra_id
      JOIN disenos d ON d.id = c.id_modelo
      LEFT JOIN conversaciones conv ON conv.orden_fabricacion_id = o.id
      WHERE o.fabricante_id = $1 AND o.estado != 'completado'
      ORDER BY o.creado_en DESC;
    `;
    const result = await pool.query(query, [fabricanteId]);
    return result.rows;
  },

  async getArchivoParaDescarga(ordenId: string) {
    const query = `
      SELECT o.fabricante_id, o.estado, c.estado AS compra_estado, d.archivo_url
      FROM ordenes_fabricacion o
      JOIN compras c ON c.id = o.compra_id
      JOIN disenos d ON d.id = c.id_modelo
      WHERE o.id = $1;
    `;
    const result = await pool.query(query, [ordenId]);
    return result.rows[0] ?? null;
  },

  // Specs del diseño de una orden para sus participantes. Nunca selecciona archivo_url.
  async getDisenoDeOrden(ordenId: string) {
    const query = `
      SELECT o.id AS orden_id, o.estado, o.fabricante_id,
             c.id_comprador, c.estado AS compra_estado,
             mc.nombre AS material_nombre,
             d.id AS diseno_id, d.titulo, d.descripcion, d.imagen_url,
             (d.preview_url IS NOT NULL) AS tiene_preview,
             d.formato, d.peso_gramos, d.especificaciones,
             cat.nombre AS categoria_nombre,
             t.nombre AS tecnologia_nombre,
             COALESCE(
               (SELECT array_agg(m.nombre ORDER BY m.nombre)
                FROM diseno_materiales dm
                JOIN materiales m ON m.id = dm.material_id
                WHERE dm.diseno_id = d.id),
               ARRAY[]::text[]
             ) AS materiales_nombres
      FROM ordenes_fabricacion o
      JOIN compras c ON c.id = o.compra_id
      JOIN disenos d ON d.id = c.id_modelo
      LEFT JOIN materiales mc ON mc.id = c.material_id
      LEFT JOIN categorias cat ON cat.id = d.categoria_id
      LEFT JOIN tecnologias t ON t.id = d.tecnologia_id
      WHERE o.id = $1;
    `;
    const result = await pool.query(query, [ordenId]);
    return result.rows[0] ?? null;
  },

  // Dashboard del fabricante: órdenes propias en los estados indicados, más recientes primero
  // (última transición: cierre, entrega declarada o entrega confirmada). Sin email del comprador.
  async getCerradasPorFabricante(
    fabricanteId: string,
    estados: string[],
    limit: number,
    offset: number,
  ) {
    const [rows, total] = await Promise.all([
      pool.query(
        `SELECT o.id, o.compra_id, o.estado, o.precio_acordado, o.cerrado_en,
                GREATEST(o.cerrado_en, o.confirmada_en, o.entregado_en) AS actualizado_en,
                d.id AS diseno_id, d.titulo AS diseno_titulo, d.imagen_url AS diseno_imagen_url,
                u.username AS comprador_username,
                m.nombre AS material_nombre,
                conv.id AS conversacion_id
         FROM ordenes_fabricacion o
         JOIN compras c ON c.id = o.compra_id
         JOIN disenos d ON d.id = c.id_modelo
         JOIN usuarios u ON u.id = c.id_comprador
         LEFT JOIN materiales m ON m.id = c.material_id
         LEFT JOIN conversaciones conv ON conv.orden_fabricacion_id = o.id
         WHERE o.fabricante_id = $1 AND o.estado = ANY($2::text[])
         ORDER BY actualizado_en DESC NULLS LAST, o.id
         LIMIT $3 OFFSET $4;`,
        [fabricanteId, estados, limit, offset],
      ),
      pool.query<{ total: string }>(
        `SELECT COUNT(*) AS total FROM ordenes_fabricacion o
         WHERE o.fabricante_id = $1 AND o.estado = ANY($2::text[]);`,
        [fabricanteId, estados],
      ),
    ]);
    return { rows: rows.rows, total: Number(total.rows[0].total) };
  },

  // Compatible = tiene la tecnología del diseño disponible Y al menos uno de los
  // materiales indicados disponible. Siempre con parámetros: $1 tecnologiaId, $2 materialIds.
  // El comprador se excluye en SQL para que la paginación sea exacta.
  // Filtro de zonas: OR entre las selecciones (el service ya aplicó refinarZonas); sin
  // selecciones no filtra. Se evalúan los dos orígenes de ubicación del fabricante: zona_id
  // (restaurando el cero inicial; localidad de 8 o departamento de 5) y georef_localidad_id
  // (id Georef de 11 = localidad censal de 8 + 3 dígitos; prov = 2, depto = 5 primeros).
  // Así un fabricante con zona_id de departamento y georef de localidad matchea en ambos niveles.
  async getFabricantesSugeridos({
    tecnologiaId,
    materialIds,
    zonaId,
    provinciaPrefix,
    excluirUsuarioId,
    limit,
    offset,
    zonas,
  }: FabricantesSugeridosParams) {
    const query = `
      SELECT u.id, u.zona_id, u.georef_localidad_id, u.puntuacion, u.tagline, u.username
      FROM usuarios u
      CROSS JOIN LATERAL (
        SELECT array_remove(ARRAY[
          CASE
            WHEN length(u.zona_id::text) IN (7, 8) THEN lpad(u.zona_id::text, 8, '0')
            WHEN length(u.zona_id::text) IN (4, 5) THEN lpad(u.zona_id::text, 5, '0')
          END,
          CASE
            WHEN u.georef_localidad_id ~ '^[0-9]{8}([0-9]{3})?$' THEN left(u.georef_localidad_id, 8)
          END
        ], NULL) AS codigos
      ) z
      WHERE u.rol_principal = 'fabricante'
        AND u.id <> $5::uuid
        AND ${FABRICANTE_COMPATIBLE_SQL}
        AND (
          cardinality($8::text[]) + cardinality($9::text[])
            + cardinality($10::text[]) + cardinality($11::text[]) = 0
          OR EXISTS (
            SELECT 1 FROM unnest(z.codigos) AS zc(codigo)
            WHERE left(zc.codigo, 2) = ANY($8::text[])
              OR (length(zc.codigo) >= 5 AND left(zc.codigo, 5) = ANY($9::text[]))
              OR (length(zc.codigo) = 8 AND zc.codigo = ANY($10::text[]))
          )
          OR u.georef_localidad_id = ANY($11::text[])
        )
      ORDER BY
        CASE
          WHEN $3::int IS NOT NULL AND u.zona_id = $3 THEN 0
          WHEN $4::text IS NOT NULL AND u.zona_id IS NOT NULL AND (
            CASE
              WHEN length(u.zona_id::text) IN (8, 5) THEN substring(u.zona_id::text, 1, 2)
              WHEN length(u.zona_id::text) IN (7, 4) THEN '0' || substring(u.zona_id::text, 1, 1)
            END
          ) = $4::text THEN 1
          ELSE 2
        END,
        u.puntuacion DESC, u.id
      LIMIT $6 OFFSET $7;
    `;
    const result = await pool.query(query, [
      tecnologiaId,
      materialIds,
      zonaId,
      provinciaPrefix,
      excluirUsuarioId,
      limit,
      offset,
      zonas.provincias,
      zonas.departamentos,
      zonas.localidadesCensales,
      zonas.localidadesGeoref,
    ]);
    return result.rows;
  },

  // Subconjunto de fabricanteIds que cumple la misma regla de compatibilidad.
  async getIdsFabricantesCompatibles(
    fabricanteIds: string[],
    tecnologiaId: number,
    materialIds: number[],
  ): Promise<string[]> {
    const query = `
      SELECT u.id
      FROM usuarios u
      WHERE u.rol_principal = 'fabricante'
        AND u.id = ANY($3::uuid[])
        AND ${FABRICANTE_COMPATIBLE_SQL};
    `;
    const result = await pool.query<{ id: string }>(query, [
      tecnologiaId,
      materialIds,
      fabricanteIds,
    ]);
    return result.rows.map((r) => r.id);
  },
};
