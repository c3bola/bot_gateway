-- Additive FortMe migration. No existing schema or table is dropped.

CREATE SCHEMA IF NOT EXISTS gamification;

CREATE TABLE IF NOT EXISTS gamification.tb_fortme_feature (
    id_feature UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    code VARCHAR(30) UNIQUE NOT NULL,
    name VARCHAR(100) NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS gamification.tb_fortme_content (
    id_content UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    fk_id_feature UUID NOT NULL REFERENCES gamification.tb_fortme_feature(id_feature) ON DELETE RESTRICT,
    fk_created_by UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE RESTRICT,
    name VARCHAR(255) NOT NULL,
    text TEXT NOT NULL,
    telegram_file_id TEXT,
    source_url TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'inactive', 'deleted')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS gamification.tb_fortme_daily_usage (
    id_usage UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    fk_id_feature UUID NOT NULL REFERENCES gamification.tb_fortme_feature(id_feature) ON DELETE RESTRICT,
    fk_id_content UUID NOT NULL REFERENCES gamification.tb_fortme_content(id_content) ON DELETE RESTRICT,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_comunidade UUID REFERENCES community.tb_comunidade(id_comunidade) ON DELETE SET NULL,
    telegram_message_id BIGINT,
    usage_date DATE NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_fortme_daily_usage UNIQUE (fk_id_feature, fk_id_comunidade, fk_id_user, usage_date)
);

CREATE TABLE IF NOT EXISTS gamification.tb_fortme_vote (
    fk_daily_usage UUID NOT NULL REFERENCES gamification.tb_fortme_daily_usage(id_usage) ON DELETE CASCADE,
    fk_voter UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    vote VARCHAR(10) NOT NULL CHECK (vote IN ('heart', 'hat')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_daily_usage, fk_voter)
);

CREATE TABLE IF NOT EXISTS gamification.tb_elemental_season (
    id_season UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    legacy_id INT UNIQUE,
    name VARCHAR(100) NOT NULL,
    starts_at TIMESTAMPTZ,
    ends_at TIMESTAMPTZ,
    is_active BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS gamification.tb_elemental_season_variant (
    fk_id_season UUID NOT NULL REFERENCES gamification.tb_elemental_season(id_season) ON DELETE CASCADE,
    fk_id_variant INT NOT NULL REFERENCES gamification.tb_elemental_variant(id_elemental_variant) ON DELETE CASCADE,
    is_available BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY (fk_id_season, fk_id_variant)
);

CREATE TABLE IF NOT EXISTS gamification.tb_elemental_user_config (
    fk_id_user UUID PRIMARY KEY REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    dm_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    help_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    mentions_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    collection_image_id TEXT,
    collection_image_url TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS gamification.tb_elemental_cover (
    id_cover UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    fk_id_user UUID REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    telegram_file_id TEXT,
    source_url TEXT,
    is_global BOOLEAN NOT NULL DEFAULT FALSE,
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_elemental_cover_scope CHECK (
        (is_global AND fk_id_user IS NULL) OR (NOT is_global AND fk_id_user IS NOT NULL)
    )
);

CREATE TABLE IF NOT EXISTS gamification.tb_elemental_help_log (
    id_help UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    fk_id_sender UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_receiver UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_comunidade UUID REFERENCES community.tb_comunidade(id_comunidade) ON DELETE SET NULL,
    fk_id_variant INT REFERENCES gamification.tb_elemental_variant(id_elemental_variant) ON DELETE SET NULL,
    action VARCHAR(20) NOT NULL CHECK (action IN ('request', 'thank')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS gamification.tb_fortme_async_job (
    id_job UUID PRIMARY KEY,
    fk_id_comunidade UUID REFERENCES community.tb_comunidade(id_comunidade) ON DELETE SET NULL,
    fk_id_user UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    bot_id VARCHAR(100) NOT NULL,
    command VARCHAR(50) NOT NULL,
    telegram_command_message_id BIGINT,
    telegram_temporary_message_id BIGINT,
    status VARCHAR(20) NOT NULL DEFAULT 'processing'
        CHECK (status IN ('processing', 'ready', 'delivered', 'failed')),
    file_reference TEXT,
    caption TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_fortme_content_feature ON gamification.tb_fortme_content(fk_id_feature);
CREATE INDEX IF NOT EXISTS idx_fortme_usage_user_feature_date
    ON gamification.tb_fortme_daily_usage(fk_id_user, fk_id_feature, usage_date);
CREATE INDEX IF NOT EXISTS idx_elemental_help_receiver ON gamification.tb_elemental_help_log(fk_id_receiver, created_at);
CREATE INDEX IF NOT EXISTS idx_fortme_async_job_status ON gamification.tb_fortme_async_job(status, updated_at);
