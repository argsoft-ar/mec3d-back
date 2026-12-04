// Versionado simple del esquema. init.ts (SCHEMA_SQL) es siempre el esquema completo y
// registra todas las versiones; migrate.ts aplica, en orden y de forma idempotente, solo las
// versiones que le faltan a una DB existente.

export interface Migration {
  version: number;
  nombre: string;
  sql: string;
}

export const SCHEMA_MIGRATIONS_DDL = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    nombre VARCHAR(100) NOT NULL,
    aplicada_en TIMESTAMPTZ NOT NULL DEFAULT now()
  );
`;

// Invariante del ledger verificada al COMMIT: por cada pago con movimientos, la retención y la
// suma del desglose igualan pagos.monto_centavos. Los reembolsos quedan fuera del chequeo.
export const LEDGER_TRIGGER_SQL = `
  CREATE OR REPLACE FUNCTION fn_verificar_ledger_pago() RETURNS trigger AS $fn$
  DECLARE
    v_monto BIGINT;
    v_retencion BIGINT;
    v_suma BIGINT;
  BEGIN
    SELECT monto_centavos INTO v_monto FROM pagos WHERE id = NEW.pago_id;
    SELECT monto_centavos INTO v_retencion
      FROM movimientos WHERE pago_id = NEW.pago_id AND tipo = 'retencion';
    SELECT COALESCE(SUM(monto_centavos), 0) INTO v_suma
      FROM movimientos
      WHERE pago_id = NEW.pago_id
        AND tipo IN ('comision_plataforma', 'regalia_disenador', 'pago_fabricante', 'pago_disenador');
    IF v_retencion IS NULL OR v_retencion <> v_monto OR v_suma <> v_monto THEN
      RAISE EXCEPTION 'Ledger desbalanceado para el pago %: monto=%, retencion=%, desglose=%',
        NEW.pago_id, v_monto, v_retencion, v_suma USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END;
  $fn$ LANGUAGE plpgsql;

  DROP TRIGGER IF EXISTS trg_ledger_balanceado ON movimientos;
  CREATE CONSTRAINT TRIGGER trg_ledger_balanceado
    AFTER INSERT OR UPDATE OF monto_centavos, tipo, pago_id ON movimientos
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW
    WHEN (NEW.tipo <> 'reembolso')
    EXECUTE FUNCTION fn_verificar_ledger_pago();
`;

// Unicidad case-insensitive de username. Si ya hay duplicados no rompe el arranque: avisa y omite
// el índice. migrate.ts lo reintenta en cada deploy (idempotente) hasta que se resuelvan.
export const USERNAME_LOWER_INDEX_SQL = `
  DO $mig$
  BEGIN
    IF EXISTS (
      SELECT 1 FROM usuarios WHERE username IS NOT NULL
      GROUP BY lower(username) HAVING count(*) > 1
    ) THEN
      RAISE WARNING 'uq_usuarios_username_lower omitido: hay usernames duplicados ignorando mayúsculas; resolvelos y volvé a correr la migración';
    ELSE
      CREATE UNIQUE INDEX IF NOT EXISTS uq_usuarios_username_lower ON usuarios (lower(username));
    END IF;
  END
  $mig$;
`;

// El catálogo resuelve categorías con lower(nombre): el índice garantiza que no haya dos
// que difieran solo en mayúsculas. Falla (y revierte el deploy) si ya existieran duplicados.
export const CATEGORIAS_NOMBRE_LOWER_INDEX_SQL = `
  CREATE UNIQUE INDEX IF NOT EXISTS uq_categorias_nombre_lower ON categorias (lower(nombre));
`;

// Formato de disenos.preview_url (key en R2 generada por el backend); espejo de PREVIEW_KEY_REGEX.
export const PREVIEW_URL_CHECK_SQL = `preview_url IS NULL OR preview_url ~ '^previews/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.stl$'`;

// preview_url es un derivado regenerable (previews:backfill): las filas que no cumplen el
// formato se anulan antes de validar, as\u00ed la migraci\u00f3n no falla con datos existentes.
const PREVIEW_URL_CHECK_MIGRATION_SQL = `
  DO $mig$
  BEGIN
    UPDATE disenos SET preview_url = NULL
      WHERE NOT (${PREVIEW_URL_CHECK_SQL});
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'chk_diseno_preview_key' AND conrelid = 'disenos'::regclass
    ) THEN
      ALTER TABLE disenos ADD CONSTRAINT chk_diseno_preview_key
        CHECK (${PREVIEW_URL_CHECK_SQL}) NOT VALID;
    END IF;
    ALTER TABLE disenos VALIDATE CONSTRAINT chk_diseno_preview_key;
  END
  $mig$;
`;

// Una sola compra de descarga activa por comprador + diseño.
export const COMPRA_DESCARGA_ACTIVA_INDEX_SQL = `
  CREATE UNIQUE INDEX IF NOT EXISTS uq_compra_descarga_activa
    ON compras (id_comprador, id_modelo)
    WHERE tipo = 'descarga' AND estado IN ('pendiente_pago', 'pagada', 'completada');
`;

// Duplicados previos: se cancelan las descargas 'pendiente_pago' sobrantes (sin pago aprobado),
// conservando la pagada o, si no hay, la pendiente más reciente. Nunca se tocan compras cobradas;
// si aun así quedan duplicados (dos pagadas) se avisa y se omite el índice, como en v3.
const COMPRA_DESCARGA_ACTIVA_MIGRATION_SQL = `
  DO $mig$
  BEGIN
    WITH ranking AS (
      SELECT c.id, c.estado,
             row_number() OVER (
               PARTITION BY c.id_comprador, c.id_modelo
               ORDER BY (c.estado <> 'pendiente_pago') DESC, c.fecha DESC, c.id
             ) AS rn
      FROM compras c
      WHERE c.tipo = 'descarga' AND c.estado IN ('pendiente_pago', 'pagada', 'completada')
    )
    UPDATE compras c SET estado = 'cancelada', cancelada_en = now()
      FROM ranking r
      WHERE c.id = r.id AND r.rn > 1 AND r.estado = 'pendiente_pago'
        AND NOT EXISTS (
          SELECT 1 FROM pagos p WHERE p.compra_id = c.id AND p.estado = 'aprobado'
        );
    IF EXISTS (
      SELECT 1 FROM compras
      WHERE tipo = 'descarga' AND estado IN ('pendiente_pago', 'pagada', 'completada')
      GROUP BY id_comprador, id_modelo HAVING count(*) > 1
    ) THEN
      RAISE WARNING 'uq_compra_descarga_activa omitido: hay compras de descarga cobradas duplicadas; resolvelas y volvé a correr la migración';
    ELSE
      ${COMPRA_DESCARGA_ACTIVA_INDEX_SQL}
    END IF;
  END
  $mig$;
`;

// Última lectura de cada participante por conversación (cálculo de mensajes no leídos).
export const CONVERSACION_LECTURAS_SQL = `
  CREATE TABLE IF NOT EXISTS conversacion_lecturas (
    conversacion_id UUID NOT NULL,
    usuario_id UUID NOT NULL,
    ultima_lectura_en TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (conversacion_id, usuario_id),
    CONSTRAINT fk_lectura_conversacion FOREIGN KEY (conversacion_id) REFERENCES conversaciones(id) ON DELETE CASCADE,
    CONSTRAINT fk_lectura_usuario FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_conversacion_lecturas_usuario ON conversacion_lecturas (usuario_id);
`;

// Índices del listado público de diseños (GET /productos). Todos parciales sobre los diseños
// activos: el listado siempre filtra eliminado_en IS NULL.

// Búsqueda sin tildes ni mayúsculas: lower(public.f_unaccent(col)) LIKE '%' || <término normalizado
// con lower(public.f_unaccent(...)) y comodines escapados> || '%' (ver diseno.repository.ts),
// resuelta por índices GIN de trigramas sobre esa misma expresión de columna.
// unaccent() es STABLE (depende del search_path y del diccionario) y no se puede indexar: el
// wrapper IMMUTABLE fija esquema y diccionario. Orden válido: extensiones -> función -> índices.
export const DISENOS_BUSQUEDA_SQL = `
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
  CREATE EXTENSION IF NOT EXISTS unaccent;
  CREATE OR REPLACE FUNCTION public.f_unaccent(text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
    AS $fn$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $fn$;
  CREATE INDEX IF NOT EXISTS idx_disenos_titulo_unaccent_trgm
    ON disenos USING gin (lower(public.f_unaccent(titulo)) gin_trgm_ops) WHERE eliminado_en IS NULL;
  CREATE INDEX IF NOT EXISTS idx_disenos_descripcion_unaccent_trgm
    ON disenos USING gin (lower(public.f_unaccent(descripcion)) gin_trgm_ops) WHERE eliminado_en IS NULL;
`;

// Un btree por cada orden de sortBy, con d.id como desempate (mismo orden que ORDEN_LISTADO en
// diseno.repository.ts), más el filtro por categoría.
export const DISENOS_ORDEN_INDEXES_SQL = `
  CREATE INDEX IF NOT EXISTS idx_disenos_activos_creado
    ON disenos (creado_en DESC, id DESC) WHERE eliminado_en IS NULL;
  CREATE INDEX IF NOT EXISTS idx_disenos_activos_precio
    ON disenos (precio_base, id) WHERE eliminado_en IS NULL;
  CREATE INDEX IF NOT EXISTS idx_disenos_activos_rating
    ON disenos (rating DESC NULLS LAST, id DESC) WHERE eliminado_en IS NULL;
  CREATE INDEX IF NOT EXISTS idx_disenos_activos_descargas
    ON disenos (descargas DESC NULLS LAST, id DESC) WHERE eliminado_en IS NULL;
  CREATE INDEX IF NOT EXISTS idx_disenos_activos_categoria
    ON disenos (categoria_id) WHERE eliminado_en IS NULL;
`;

// Diseños activos de un diseñador: filtro disenadorId del listado, resumen público (agregado) y
// "mis diseños" (mismo orden que ORDEN_LISTADO.recientes). El idx_disenos_disenador completo
// se conserva: lo usan lecturas que incluyen eliminados (FK, accesos a archivos comprados).
export const DISENOS_DISENADOR_INDEX_SQL = `
  CREATE INDEX IF NOT EXISTS idx_disenos_activos_disenador
    ON disenos (disenador_id, creado_en DESC, id DESC) WHERE eliminado_en IS NULL;
`;

// Esquema vigente de los índices del listado (init.ts, DBs nuevas).
export const DISENOS_LISTADO_INDEXES_SQL = `
  ${DISENOS_BUSQUEDA_SQL}
  ${DISENOS_ORDEN_INDEXES_SQL}
  ${DISENOS_DISENADOR_INDEX_SQL}
`;

// ── Panel de administración (v15) ────────────────────────────────────────────
// Una transferencia manual que cubre varios payouts de un mismo vendedor. referencia UNIQUE:
// una referencia identifica una sola transferencia (base de la idempotencia del lote).
export const PAYOUT_LOTES_SQL = `
  CREATE TABLE IF NOT EXISTS payout_lotes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    usuario_id UUID NOT NULL,
    referencia VARCHAR(255) NOT NULL,
    destino VARCHAR(255) NOT NULL,
    monto_total_centavos BIGINT NOT NULL CHECK (monto_total_centavos > 0),
    cantidad INTEGER NOT NULL CHECK (cantidad > 0),
    admin_id UUID NOT NULL,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_payout_lote_referencia UNIQUE (referencia),
    CONSTRAINT fk_payout_lote_usuario FOREIGN KEY (usuario_id) REFERENCES usuarios(id),
    CONSTRAINT fk_payout_lote_admin FOREIGN KEY (admin_id) REFERENCES usuarios(id)
  );
  CREATE INDEX IF NOT EXISTS idx_payout_lotes_usuario ON payout_lotes (usuario_id, creado_en DESC);
`;

// Consistencia de la resolución de revisiones admin: resuelta => quién y nota, y solo sobre
// algo marcado para revisión.
export const PAGO_REVISION_RESUELTA_CHECK_SQL = `revision_resuelta_en IS NULL OR (revision_admin AND revision_resuelta_por IS NOT NULL AND revision_nota IS NOT NULL)`;
export const ORDEN_REVISION_RESUELTA_CHECK_SQL = `revision_resuelta_en IS NULL OR (requiere_revision_admin AND revision_resuelta_por IS NOT NULL AND revision_nota IS NOT NULL)`;
// Solo un movimiento pagado puede pertenecer a un lote.
export const MOVIMIENTO_LOTE_CHECK_SQL = `payout_lote_id IS NULL OR estado = 'pagado'`;

// Índices del panel admin (idempotentes): listado de compras por fecha, historial de payouts,
// búsqueda por referencia y revisiones pendientes.
export const PANEL_ADMIN_INDEXES_SQL = `
  CREATE INDEX IF NOT EXISTS idx_compras_fecha ON compras (fecha DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_movimientos_pagados
    ON movimientos (pagado_en DESC, id DESC) WHERE estado = 'pagado';
  CREATE INDEX IF NOT EXISTS idx_movimientos_payout_referencia
    ON movimientos (payout_referencia) WHERE payout_referencia IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_movimientos_payout_lote
    ON movimientos (payout_lote_id) WHERE payout_lote_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_pagos_revision_pendiente
    ON pagos (creado_en) WHERE revision_admin AND revision_resuelta_en IS NULL;
  CREATE INDEX IF NOT EXISTS idx_ordenes_revision_pendiente
    ON ordenes_fabricacion (revision_desde) WHERE requiere_revision_admin AND revision_resuelta_en IS NULL;
`;

// Agrega un CHECK sin bloquear la tabla en el ADD (NOT VALID) y lo valida después; idempotente.
function checkConstraintMigrationSql(
  tabla: string,
  nombre: string,
  expresion: string,
): string {
  return `
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = '${nombre}' AND conrelid = '${tabla}'::regclass
    ) THEN
      ALTER TABLE ${tabla} ADD CONSTRAINT ${nombre} CHECK (${expresion}) NOT VALID;
    END IF;
    ALTER TABLE ${tabla} VALIDATE CONSTRAINT ${nombre};`;
}

const PANEL_ADMIN_MIGRATION_SQL = `
  ALTER TABLE usuarios
    ADD COLUMN IF NOT EXISTS creado_por_admin_id UUID NULL REFERENCES usuarios(id);

  ${PAYOUT_LOTES_SQL}

  ALTER TABLE movimientos
    ADD COLUMN IF NOT EXISTS payout_lote_id UUID NULL REFERENCES payout_lotes(id);

  ALTER TABLE pagos
    ADD COLUMN IF NOT EXISTS revision_resuelta_por UUID NULL REFERENCES usuarios(id),
    ADD COLUMN IF NOT EXISTS revision_resuelta_en TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS revision_nota TEXT NULL;

  ALTER TABLE ordenes_fabricacion
    ADD COLUMN IF NOT EXISTS revision_resuelta_por UUID NULL REFERENCES usuarios(id),
    ADD COLUMN IF NOT EXISTS revision_resuelta_en TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS revision_nota TEXT NULL;

  DO $mig$
  BEGIN
    ${checkConstraintMigrationSql("pagos", "chk_pago_revision_resuelta", PAGO_REVISION_RESUELTA_CHECK_SQL)}
    ${checkConstraintMigrationSql("ordenes_fabricacion", "chk_orden_revision_resuelta", ORDEN_REVISION_RESUELTA_CHECK_SQL)}
    ${checkConstraintMigrationSql("movimientos", "chk_movimiento_lote", MOVIMIENTO_LOTE_CHECK_SQL)}
  END
  $mig$;

  ${PANEL_ADMIN_INDEXES_SQL}
`;

// 1 = esquema con ledger de pagos y código de entrega HMAC (anterior al versionado).
// 2 = hardening: uploads, disputas, retención de payouts, cooldown de cuenta, reintentos de
//     webhook, invariantes del ledger. Todas las sentencias son idempotentes.
// 3 = unicidad case-insensitive de username.
// 4 = planos técnicos: disenos.tecnologia_id nullable y categoría 'Planos técnicos'.
// 5 = unicidad case-insensitive del nombre de categoría (el catálogo se resuelve con lower()).
// 6 = disenos.preview_url: key en R2 del preview 3D degradado (público, vía URL firmada).
// 7 = CHECK estricto de formato sobre disenos.preview_url (previews/<uuid>.stl).
// 8 = disenos.peso_gramos, categorías 'Envases' y 'Piezas varias', una descarga activa por
//     comprador + diseño.
// 9 = conversacion_lecturas (mensajes no leídos) con backfill: lo histórico queda leído.
// 10 = cierre de conversación por participante (cerrada_por_comprador_en / _fabricante_en).
// 11 = listado de diseños con búsqueda/filtros/orden: pg_trgm + índices parciales (reemplaza
//      idx_disenos_activos por idx_disenos_activos_creado, que agrega el desempate por id).
// 12 = compras.oculta_en: el comprador oculta de "Mis compras" las compras cerradas.
// 13 = búsqueda sin tildes: unaccent + f_unaccent (IMMUTABLE) y los trigramas de v11 pasan a
//      indexar lower(f_unaccent(col)).
// 14 = idx_disenos_activos_disenador: índice parcial (activos) por diseñador para el filtro
//      disenadorId del listado, el resumen público del diseñador y "mis diseños".
// 15 = panel admin: payout_lotes + movimientos.payout_lote_id, resolución de revisiones
//      (pagos / ordenes_fabricacion), usuarios.creado_por_admin_id e índices del panel.
export const MIGRATIONS: Migration[] = [
  { version: 1, nombre: "esquema_base", sql: "" },
  {
    version: 2,
    nombre: "hardening_uploads_disputas_payouts",
    sql: `
      ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS cuenta_mercadopago_actualizada_en TIMESTAMPTZ NULL;

      CREATE TABLE IF NOT EXISTS uploads (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        key TEXT NOT NULL,
        usuario_id UUID NOT NULL,
        tipo VARCHAR(10) NOT NULL,
        creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT uq_upload_key UNIQUE (key),
        CONSTRAINT chk_upload_tipo CHECK (tipo IN ('modelo', 'imagen')),
        CONSTRAINT fk_upload_usuario FOREIGN KEY (usuario_id) REFERENCES usuarios(id)
      );
      CREATE INDEX IF NOT EXISTS idx_uploads_usuario ON uploads (usuario_id);

      ALTER TABLE ordenes_fabricacion
        ADD COLUMN IF NOT EXISTS confirmada_en TIMESTAMPTZ NULL,
        ADD COLUMN IF NOT EXISTS disputa_motivo TEXT NULL,
        ADD COLUMN IF NOT EXISTS disputa_abierta_por UUID NULL REFERENCES usuarios(id),
        ADD COLUMN IF NOT EXISTS disputa_abierta_en TIMESTAMPTZ NULL,
        ADD COLUMN IF NOT EXISTS disputa_resolucion VARCHAR(30) NULL,
        ADD COLUMN IF NOT EXISTS disputa_resuelta_por UUID NULL REFERENCES usuarios(id),
        ADD COLUMN IF NOT EXISTS disputa_resuelta_en TIMESTAMPTZ NULL,
        ADD COLUMN IF NOT EXISTS disputa_nota TEXT NULL,
        ADD COLUMN IF NOT EXISTS requiere_revision_admin BOOLEAN NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS revision_motivo VARCHAR(100) NULL,
        ADD COLUMN IF NOT EXISTS revision_desde TIMESTAMPTZ NULL;

      ALTER TABLE ordenes_fabricacion DROP CONSTRAINT IF EXISTS ordenes_fabricacion_estado_check;
      ALTER TABLE ordenes_fabricacion DROP CONSTRAINT IF EXISTS chk_orden_estado;
      ALTER TABLE ordenes_fabricacion ADD CONSTRAINT chk_orden_estado
        CHECK (estado IN ('solicitado', 'en_negociacion', 'trato_cerrado', 'confirmada', 'en_disputa', 'rechazado', 'cancelado', 'completado'));
      ALTER TABLE ordenes_fabricacion DROP CONSTRAINT IF EXISTS chk_orden_resolucion;
      ALTER TABLE ordenes_fabricacion ADD CONSTRAINT chk_orden_resolucion
        CHECK (disputa_resolucion IS NULL OR disputa_resolucion IN ('liberar_fabricante', 'reembolsar_comprador')) NOT VALID;
      ALTER TABLE ordenes_fabricacion DROP CONSTRAINT IF EXISTS chk_orden_disputa_abierta;
      ALTER TABLE ordenes_fabricacion ADD CONSTRAINT chk_orden_disputa_abierta
        CHECK (estado <> 'en_disputa' OR (disputa_motivo IS NOT NULL AND disputa_abierta_por IS NOT NULL)) NOT VALID;
      ALTER TABLE ordenes_fabricacion DROP CONSTRAINT IF EXISTS chk_orden_disputa_resuelta;
      ALTER TABLE ordenes_fabricacion ADD CONSTRAINT chk_orden_disputa_resuelta
        CHECK (disputa_resolucion IS NULL OR (disputa_resuelta_por IS NOT NULL AND disputa_resuelta_en IS NOT NULL AND disputa_nota IS NOT NULL)) NOT VALID;
      ALTER TABLE ordenes_fabricacion DROP CONSTRAINT IF EXISTS chk_orden_precios;
      ALTER TABLE ordenes_fabricacion ADD CONSTRAINT chk_orden_precios
        CHECK ((precio_propuesto_comprador IS NULL OR precio_propuesto_comprador > 0)
           AND (precio_propuesto_fabricante IS NULL OR precio_propuesto_fabricante > 0)) NOT VALID;
      ALTER TABLE ordenes_fabricacion DROP CONSTRAINT IF EXISTS chk_orden_intentos;
      ALTER TABLE ordenes_fabricacion ADD CONSTRAINT chk_orden_intentos CHECK (intentos_codigo >= 0) NOT VALID;

      DROP INDEX IF EXISTS uq_orden_cerrada_por_compra;
      CREATE UNIQUE INDEX uq_orden_cerrada_por_compra
        ON ordenes_fabricacion (compra_id)
        WHERE estado IN ('trato_cerrado', 'confirmada', 'en_disputa', 'completado');
      CREATE INDEX IF NOT EXISTS idx_ordenes_revision
        ON ordenes_fabricacion (creado_en) WHERE requiere_revision_admin;

      ALTER TABLE pagos
        ADD COLUMN IF NOT EXISTS revision_admin BOOLEAN NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS revision_motivo VARCHAR(100) NULL,
        ADD COLUMN IF NOT EXISTS payouts_pagados_al_reembolsar INTEGER NOT NULL DEFAULT 0;
      -- Filas previas al constraint: se completan para que los UPDATE posteriores no lo violen.
      UPDATE pagos SET aprobado_en = COALESCE(aprobado_en, actualizado_en)
        WHERE estado = 'aprobado' AND aprobado_en IS NULL;
      ALTER TABLE pagos DROP CONSTRAINT IF EXISTS pagos_moneda_check;
      ALTER TABLE pagos DROP CONSTRAINT IF EXISTS chk_pago_moneda;
      ALTER TABLE pagos ADD CONSTRAINT chk_pago_moneda CHECK (moneda ~ '^[A-Z]{3}$');
      ALTER TABLE pagos DROP CONSTRAINT IF EXISTS chk_pago_aprobado_en;
      ALTER TABLE pagos ADD CONSTRAINT chk_pago_aprobado_en
        CHECK (estado <> 'aprobado' OR aprobado_en IS NOT NULL) NOT VALID;
      CREATE INDEX IF NOT EXISTS idx_pagos_revision ON pagos (creado_en) WHERE revision_admin;

      ALTER TABLE movimientos
        ADD COLUMN IF NOT EXISTS liberable_desde TIMESTAMPTZ NULL,
        ADD COLUMN IF NOT EXISTS payout_destino VARCHAR(255) NULL,
        ADD COLUMN IF NOT EXISTS payout_admin_id UUID NULL REFERENCES usuarios(id);
      UPDATE movimientos SET liberable_desde = COALESCE(liberado_en, creado_en)
        WHERE estado = 'pendiente_payout' AND liberable_desde IS NULL;
      UPDATE movimientos SET payout_destino = 'previo_a_auditoria'
        WHERE estado = 'pagado' AND payout_destino IS NULL;
      ALTER TABLE movimientos DROP CONSTRAINT IF EXISTS chk_movimiento_pagado;
      ALTER TABLE movimientos ADD CONSTRAINT chk_movimiento_pagado
        CHECK (estado <> 'pagado' OR (pagado_en IS NOT NULL AND payout_referencia IS NOT NULL AND payout_destino IS NOT NULL)) NOT VALID;
      ALTER TABLE movimientos DROP CONSTRAINT IF EXISTS chk_movimiento_liberable;
      ALTER TABLE movimientos ADD CONSTRAINT chk_movimiento_liberable
        CHECK (estado <> 'pendiente_payout' OR liberable_desde IS NOT NULL) NOT VALID;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_retencion_por_compra
        ON movimientos (compra_id) WHERE tipo = 'retencion';
      CREATE UNIQUE INDEX IF NOT EXISTS uq_orden_compra_fabricante_vigente
        ON ordenes_fabricacion (compra_id, fabricante_id)
        WHERE estado NOT IN ('cancelado', 'rechazado');
      CREATE INDEX IF NOT EXISTS idx_pagos_reembolso_pendiente ON pagos (creado_en) WHERE reembolso_pendiente;
      CREATE INDEX IF NOT EXISTS idx_movimientos_payout_pendiente
        ON movimientos (creado_en) WHERE estado = 'pendiente_payout';

      ALTER TABLE webhook_eventos ADD COLUMN IF NOT EXISTS intentos INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE webhook_eventos DROP CONSTRAINT IF EXISTS webhook_eventos_estado_check;
      ALTER TABLE webhook_eventos DROP CONSTRAINT IF EXISTS chk_webhook_estado;
      ALTER TABLE webhook_eventos ADD CONSTRAINT chk_webhook_estado
        CHECK (estado IN ('procesado', 'ignorado', 'rechazado', 'reintentable'));

      ${LEDGER_TRIGGER_SQL}
    `,
  },
  {
    version: 3,
    nombre: "username_unico_case_insensitive",
    sql: USERNAME_LOWER_INDEX_SQL,
  },
  {
    version: 4,
    nombre: "planos_tecnicos",
    sql: `
      ALTER TABLE disenos ALTER COLUMN tecnologia_id DROP NOT NULL;

      INSERT INTO categorias (nombre, descripcion) VALUES
        ('Planos técnicos', 'Planos técnicos en PDF, DWG o DXF (solo descarga, sin fabricación)')
      ON CONFLICT (nombre) DO NOTHING;
    `,
  },
  {
    version: 5,
    nombre: "categorias_nombre_unico_lower",
    sql: CATEGORIAS_NOMBRE_LOWER_INDEX_SQL,
  },
  {
    version: 6,
    nombre: "diseno_preview_url",
    sql: `ALTER TABLE disenos ADD COLUMN IF NOT EXISTS preview_url TEXT NULL;`,
  },
  {
    version: 7,
    nombre: "diseno_preview_url_check",
    sql: PREVIEW_URL_CHECK_MIGRATION_SQL,
  },
  {
    version: 8,
    nombre: "peso_categorias_descarga_unica",
    sql: `
      ALTER TABLE disenos ADD COLUMN IF NOT EXISTS peso_gramos INTEGER NULL;
      ALTER TABLE disenos DROP CONSTRAINT IF EXISTS chk_diseno_peso_gramos;
      ALTER TABLE disenos ADD CONSTRAINT chk_diseno_peso_gramos
        CHECK (peso_gramos IS NULL OR peso_gramos > 0);

      -- Sin target: cubre tanto UNIQUE (nombre) como uq_categorias_nombre_lower.
      INSERT INTO categorias (nombre, descripcion) VALUES
        ('Envases', 'Envases, frascos, tapas y contenedores'),
        ('Piezas varias', 'Piezas y componentes de uso general')
      ON CONFLICT DO NOTHING;

      ${COMPRA_DESCARGA_ACTIVA_MIGRATION_SQL}
    `,
  },
  {
    version: 9,
    nombre: "conversacion_lecturas",
    sql: `
      ${CONVERSACION_LECTURAS_SQL}
      CREATE INDEX IF NOT EXISTS idx_mensajes_conversacion ON mensajes (conversacion_id, creado_en);

      INSERT INTO conversacion_lecturas (conversacion_id, usuario_id, ultima_lectura_en)
      SELECT id, comprador_id, now() FROM conversaciones
      UNION
      SELECT id, fabricante_id, now() FROM conversaciones
      ON CONFLICT DO NOTHING;
    `,
  },
  {
    version: 10,
    nombre: "conversacion_cierre_por_usuario",
    sql: `
      ALTER TABLE conversaciones
        ADD COLUMN IF NOT EXISTS cerrada_por_comprador_en TIMESTAMPTZ NULL,
        ADD COLUMN IF NOT EXISTS cerrada_por_fabricante_en TIMESTAMPTZ NULL;
    `,
  },
  {
    version: 11,
    nombre: "disenos_listado_busqueda",
    // SQL congelado tal como se aplicó (los trigramas sobre la columna cruda los reemplaza v13).
    sql: `
      CREATE EXTENSION IF NOT EXISTS pg_trgm;
      CREATE INDEX IF NOT EXISTS idx_disenos_titulo_trgm
        ON disenos USING gin (titulo gin_trgm_ops) WHERE eliminado_en IS NULL;
      CREATE INDEX IF NOT EXISTS idx_disenos_descripcion_trgm
        ON disenos USING gin (descripcion gin_trgm_ops) WHERE eliminado_en IS NULL;
      ${DISENOS_ORDEN_INDEXES_SQL}
      DROP INDEX IF EXISTS idx_disenos_activos;
    `,
  },
  {
    version: 12,
    nombre: "compras_oculta_en",
    sql: `ALTER TABLE compras ADD COLUMN IF NOT EXISTS oculta_en TIMESTAMPTZ NULL;`,
  },
  {
    version: 13,
    nombre: "disenos_busqueda_unaccent",
    sql: `
      DROP INDEX IF EXISTS idx_disenos_titulo_trgm;
      DROP INDEX IF EXISTS idx_disenos_descripcion_trgm;
      ${DISENOS_BUSQUEDA_SQL}
    `,
  },
  {
    version: 14,
    nombre: "disenos_activos_por_disenador",
    sql: DISENOS_DISENADOR_INDEX_SQL,
  },
  {
    version: 15,
    nombre: "panel_admin",
    sql: PANEL_ADMIN_MIGRATION_SQL,
  },
];

export const SCHEMA_VERSION_ACTUAL = MIGRATIONS[MIGRATIONS.length - 1].version;

// Registra todas las versiones como aplicadas (esquema recién creado por init.ts).
export const SCHEMA_VERSIONS_SQL = `
  INSERT INTO schema_migrations (version, nombre) VALUES
    ${MIGRATIONS.map((m) => `(${m.version}, '${m.nombre}')`).join(",\n    ")}
  ON CONFLICT (version) DO NOTHING;
`;
