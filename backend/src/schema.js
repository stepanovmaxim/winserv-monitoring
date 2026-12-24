const db = require('./db');

async function initSchema() {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      google_id TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE NOT NULL,
      name TEXT,
      avatar_url TEXT,
      role TEXT DEFAULT 'pending' CHECK(role IN ('admin','viewer','pending')),
      created_at TIMESTAMPTZ DEFAULT NOW(),
      approved_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS customers (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      active INTEGER DEFAULT 1,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    -- Maps an AD domain suffix (e.g. semargl.pro) to a customer, so domain-joined
    -- machines inherit their owner automatically on registration.
    CREATE TABLE IF NOT EXISTS domain_customers (
      domain TEXT PRIMARY KEY,
      customer_id INTEGER REFERENCES customers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS server_groups (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS servers (
      id SERIAL PRIMARY KEY,
      hostname TEXT NOT NULL,
      description TEXT DEFAULT '',
      ip_address TEXT DEFAULT '',
      group_id INTEGER REFERENCES server_groups(id) ON DELETE SET NULL,
      os_info TEXT DEFAULT '',
      status TEXT DEFAULT 'unknown' CHECK(status IN ('online','offline','warning','critical')),
      notify_cpu INTEGER DEFAULT 1,
      notify_memory INTEGER DEFAULT 1,
      notify_disk INTEGER DEFAULT 1,
      last_seen TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS metrics (
      id SERIAL PRIMARY KEY,
      server_id INTEGER REFERENCES servers(id) ON DELETE CASCADE,
      cpu_usage DOUBLE PRECISION,
      memory_total_mb DOUBLE PRECISION,
      memory_used_mb DOUBLE PRECISION,
      disk_total_gb DOUBLE PRECISION,
      disk_used_gb DOUBLE PRECISION,
      disk_free_gb DOUBLE PRECISION,
      disks_json TEXT DEFAULT '[]',
      uptime_seconds BIGINT,
      collected_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_metrics_server_time ON metrics(server_id, collected_at);

    CREATE TABLE IF NOT EXISTS system_events (
      id SERIAL PRIMARY KEY,
      server_id INTEGER REFERENCES servers(id) ON DELETE CASCADE,
      event_source TEXT DEFAULT '',
      event_id INTEGER DEFAULT 0,
      level TEXT NOT NULL CHECK(level IN ('Critical','Error','Warning','Information')),
      message TEXT DEFAULT '',
      recorded_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_events_server_level ON system_events(server_id, level);
    CREATE INDEX IF NOT EXISTS idx_events_dedup ON system_events(server_id, event_id, created_at);

    CREATE TABLE IF NOT EXISTS metrics_hourly (
      server_id INTEGER REFERENCES servers(id) ON DELETE CASCADE,
      bucket TIMESTAMPTZ NOT NULL,
      cpu_avg DOUBLE PRECISION,
      cpu_max DOUBLE PRECISION,
      mem_pct_avg DOUBLE PRECISION,
      disk_pct_avg DOUBLE PRECISION,
      sample_count INTEGER,
      PRIMARY KEY (server_id, bucket)
    );

    CREATE TABLE IF NOT EXISTS action_audit (
      id SERIAL PRIMARY KEY,
      action_id INTEGER,
      server_id INTEGER,
      hostname TEXT DEFAULT '',
      label TEXT DEFAULT '',
      new_state TEXT DEFAULT '',
      source TEXT DEFAULT '',
      actor TEXT DEFAULT '',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_audit_created ON action_audit(created_at DESC);

    CREATE TABLE IF NOT EXISTS telegram_config (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      bot_token TEXT DEFAULT '',
      chat_id TEXT DEFAULT '',
      enabled INTEGER DEFAULT 0,
      notify_disk INTEGER DEFAULT 1,
      notify_cpu INTEGER DEFAULT 1,
      notify_errors INTEGER DEFAULT 1,
      notify_offline INTEGER DEFAULT 1,
      offline_minutes INTEGER DEFAULT 3,
      cpu_threshold INTEGER DEFAULT 90,
      memory_threshold INTEGER DEFAULT 95,
      disk_threshold INTEGER DEFAULT 90,
      authorized_chats TEXT DEFAULT '',
      viewer_chats TEXT DEFAULT '',
      webhook_secret TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS agent_tokens (
      id SERIAL PRIMARY KEY,
      server_id INTEGER REFERENCES servers(id) ON DELETE CASCADE,
      token TEXT UNIQUE NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS alert_state (
      key TEXT PRIMARY KEY,
      active INTEGER DEFAULT 0,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );

    -- Planned mute windows. scope_type: global | customer | group | server.
    -- While NOW() is inside a matching window, alerts (incl. offline) are suppressed.
    CREATE TABLE IF NOT EXISTS maintenance_windows (
      id SERIAL PRIMARY KEY,
      scope_type TEXT NOT NULL CHECK(scope_type IN ('global','customer','group','server')),
      scope_id INTEGER,
      starts_at TIMESTAMPTZ NOT NULL,
      ends_at TIMESTAMPTZ NOT NULL,
      reason TEXT DEFAULT '',
      created_by TEXT DEFAULT '',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_maint_active ON maintenance_windows(starts_at, ends_at);

    -- Online/offline transition log, for flapping detection.
    CREATE TABLE IF NOT EXISTS status_log (
      id SERIAL PRIMARY KEY,
      server_id INTEGER REFERENCES servers(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      changed_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_statuslog_server_time ON status_log(server_id, changed_at);

    -- Agentless external checks run from the backend (reachable targets only:
    -- public IPs, gateways, VPN/mail/web endpoints). kind: ping | tcp | http | tls.
    CREATE TABLE IF NOT EXISTS checks (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      kind TEXT NOT NULL CHECK(kind IN ('ping','tcp','http','tls')),
      host TEXT NOT NULL,
      port INTEGER,
      target TEXT DEFAULT '',
      interval_sec INTEGER DEFAULT 60,
      enabled INTEGER DEFAULT 1,
      status TEXT DEFAULT 'unknown' CHECK(status IN ('up','down','unknown')),
      last_latency_ms INTEGER,
      last_checked TIMESTAMPTZ,
      last_error TEXT DEFAULT '',
      cert_expires_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS check_events (
      id SERIAL PRIMARY KEY,
      check_id INTEGER REFERENCES checks(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      latency_ms INTEGER,
      detail TEXT DEFAULT '',
      at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_check_events_time ON check_events(check_id, at DESC);

    -- One-shot control commands (reboot, restart a service). Queued here,
    -- delivered to the agent on its next check-in, executed once, reported back.
    CREATE TABLE IF NOT EXISTS server_commands (
      id SERIAL PRIMARY KEY,
      server_id INTEGER REFERENCES servers(id) ON DELETE CASCADE,
      ctype TEXT NOT NULL CHECK(ctype IN ('reboot','restart_service')),
      param TEXT DEFAULT '',
      status TEXT DEFAULT 'pending' CHECK(status IN ('pending','done','failed')),
      result TEXT DEFAULT '',
      requested_by TEXT DEFAULT '',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      executed_at TIMESTAMPTZ
    );

    CREATE INDEX IF NOT EXISTS idx_commands_pending ON server_commands(server_id, status);

    -- Security-log logons: 4625 failures (brute-force signal) and 4624 RDP successes.
    CREATE TABLE IF NOT EXISTS security_events (
      id SERIAL PRIMARY KEY,
      server_id INTEGER REFERENCES servers(id) ON DELETE CASCADE,
      event TEXT NOT NULL,
      account TEXT DEFAULT '',
      ip TEXT DEFAULT '',
      logon_type TEXT DEFAULT '',
      recorded_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_sec_server_time ON security_events(server_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_sec_ip_time ON security_events(ip, created_at);

    -- Current health snapshot per server (replaced on each agent health report).
    -- kind: service_stopped | cert_expiring | task_failed.
    CREATE TABLE IF NOT EXISTS health_items (
      id SERIAL PRIMARY KEY,
      server_id INTEGER REFERENCES servers(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      name TEXT DEFAULT '',
      detail TEXT DEFAULT '',
      expires_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_health_server ON health_items(server_id, kind);

    CREATE TABLE IF NOT EXISTS server_actions (
      id SERIAL PRIMARY KEY,
      server_id INTEGER REFERENCES servers(id) ON DELETE CASCADE,
      label TEXT NOT NULL DEFAULT '',
      file_path TEXT NOT NULL DEFAULT '',
      enabled INTEGER DEFAULT 0,
      applied INTEGER DEFAULT 1,
      logout_users INTEGER DEFAULT 1,
      allowed_chats TEXT DEFAULT '',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    -- Central alert journal: every notification that fires (threshold, offline,
    -- flapping, service, cert, brute-force, check) is recorded here for the panel,
    -- with acknowledge/snooze state. severity: info | warning | critical.
    CREATE TABLE IF NOT EXISTS alerts (
      id SERIAL PRIMARY KEY,
      severity TEXT DEFAULT 'warning' CHECK(severity IN ('info','warning','critical')),
      kind TEXT DEFAULT '',
      server_id INTEGER REFERENCES servers(id) ON DELETE SET NULL,
      check_id INTEGER REFERENCES checks(id) ON DELETE SET NULL,
      customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      title TEXT DEFAULT '',
      message TEXT DEFAULT '',
      acknowledged_at TIMESTAMPTZ,
      acknowledged_by TEXT DEFAULT '',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_alerts_created ON alerts(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_alerts_unacked ON alerts(acknowledged_at, created_at DESC);
  `);

  await db.exec(`ALTER TABLE metrics ADD COLUMN IF NOT EXISTS disks_json TEXT DEFAULT '[]'`);

  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS description TEXT DEFAULT ''`);
  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS notify_cpu INTEGER DEFAULT 1`);
  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS notify_memory INTEGER DEFAULT 1`);
  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS notify_disk INTEGER DEFAULT 1`);
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS offline_minutes INTEGER DEFAULT 3`);
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS authorized_chats TEXT DEFAULT ''`);
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS viewer_chats TEXT DEFAULT ''`);
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS webhook_secret TEXT DEFAULT ''`);
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS cpu_threshold INTEGER DEFAULT 90`);
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS memory_threshold INTEGER DEFAULT 95`);
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS disk_threshold INTEGER DEFAULT 90`);
  await db.exec(`ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check`);
  await db.exec(`ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','viewer','pending'))`);
  await db.exec(`ALTER TABLE server_actions ADD COLUMN IF NOT EXISTS applied INTEGER DEFAULT 1`);
  await db.exec(`ALTER TABLE server_actions ADD COLUMN IF NOT EXISTS allowed_chats TEXT DEFAULT ''`);
  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL`);
  await db.exec(`CREATE INDEX IF NOT EXISTS idx_servers_customer ON servers(customer_id)`);

  // Per-entity threshold overrides (NULL = inherit: server → group → customer → global).
  for (const tbl of ['servers', 'server_groups', 'customers']) {
    await db.exec(`ALTER TABLE ${tbl} ADD COLUMN IF NOT EXISTS cpu_threshold INTEGER`);
    await db.exec(`ALTER TABLE ${tbl} ADD COLUMN IF NOT EXISTS memory_threshold INTEGER`);
    await db.exec(`ALTER TABLE ${tbl} ADD COLUMN IF NOT EXISTS disk_threshold INTEGER`);
  }

  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS digest_enabled INTEGER DEFAULT 0`);
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS digest_hour INTEGER DEFAULT 9`);
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS digest_last_sent DATE`);
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS flap_threshold INTEGER DEFAULT 6`);

  // Daily hide/show schedule for a file-action (HH:MM, server local time).
  await db.exec(`ALTER TABLE server_actions ADD COLUMN IF NOT EXISTS schedule_enabled INTEGER DEFAULT 0`);
  await db.exec(`ALTER TABLE server_actions ADD COLUMN IF NOT EXISTS schedule_hide TEXT DEFAULT ''`);
  await db.exec(`ALTER TABLE server_actions ADD COLUMN IF NOT EXISTS schedule_show TEXT DEFAULT ''`);

  // Agent self-reported version, for the fleet update view.
  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS agent_version TEXT DEFAULT ''`);
  // windows | linux — agents report it; drives the icon and the "outdated" check.
  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS platform TEXT DEFAULT 'windows'`);
  // Why a host is stuck on an old agent (download vs install, with the reason),
  // reported by the agent itself so a failed self-update is visible in the panel.
  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS update_error TEXT DEFAULT ''`);

  // Deep-health fields reported by the agent.
  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS pending_reboot INTEGER DEFAULT 0`);
  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS health_at TIMESTAMPTZ`);

  // Optional extra alert channel (webhook — Slack/Teams/custom).
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS alert_webhook_url TEXT DEFAULT ''`);
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS alert_webhook_enabled INTEGER DEFAULT 0`);

  // RDP brute-force alerting.
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS notify_bruteforce INTEGER DEFAULT 1`);
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS bruteforce_threshold INTEGER DEFAULT 10`);

  // Health: services to ignore (NULL = use built-in defaults; edited in Settings).
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS service_ignore TEXT`);

  // Microsoft Defender posture, one row per server, replaced on each report.
  // available=0 means the Defender cmdlets are absent (third-party AV or the
  // feature is removed) — that is reported, not treated as "protection off".
  await db.exec(`
    CREATE TABLE IF NOT EXISTS defender_status (
      server_id INTEGER PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
      available INTEGER DEFAULT 0,
      av_enabled INTEGER DEFAULT 0,
      realtime_enabled INTEGER DEFAULT 0,
      behavior_monitor INTEGER DEFAULT 0,
      tamper_protected INTEGER DEFAULT 0,
      signature_age_days INTEGER,
      signature_updated TIMESTAMPTZ,
      quick_scan_age_days INTEGER,
      full_scan_age_days INTEGER,
      engine_version TEXT DEFAULT '',
      product_version TEXT DEFAULT '',
      third_party TEXT DEFAULT '',
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  // Malware detections reported by Defender (deduped on server+time+name).
  await db.exec(`
    CREATE TABLE IF NOT EXISTS threat_detections (
      id SERIAL PRIMARY KEY,
      server_id INTEGER REFERENCES servers(id) ON DELETE CASCADE,
      name TEXT DEFAULT '',
      severity TEXT DEFAULT '',
      resource TEXT DEFAULT '',
      action_success INTEGER DEFAULT 0,
      detected_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  await db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_threat_dedup ON threat_detections(server_id, name, detected_at)`);

  // Thresholds for the Defender posture alerts.
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS notify_defender INTEGER DEFAULT 1`);
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS defender_signature_days INTEGER DEFAULT 3`);
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS defender_scan_days INTEGER DEFAULT 14`);

  // Ransomware early warning. Canary files are decoys the agent plants and then
  // hashes every run: if they change or vanish, encryption is running right now.
  // Shadow-copy count is tracked because wiping restore points is the standard
  // step immediately before encryption starts.
  // Canaries write files on monitored servers, so they are OPT-IN.
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS ransomware_canary INTEGER DEFAULT 0`);
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS notify_ransomware INTEGER DEFAULT 1`);
  // Backups create and delete a VSS snapshot every night, so a drop of one or two
  // is normal churn, not an attack. Only a mass wipe counts, and only once a
  // later report confirms the copies did not come back.
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS shadow_min_drop INTEGER DEFAULT 3`);
  await db.exec(`
    CREATE TABLE IF NOT EXISTS ransomware_status (
      server_id INTEGER PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
      canary_enabled INTEGER DEFAULT 0,
      canary_total INTEGER DEFAULT 0,
      canary_tripped INTEGER DEFAULT 0,
      tripped_detail TEXT DEFAULT '',
      shadow_copies INTEGER,
      prev_shadow_copies INTEGER,
      shadow_high INTEGER,
      zero_streak INTEGER DEFAULT 0,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  await db.exec(`ALTER TABLE ransomware_status ADD COLUMN IF NOT EXISTS shadow_high INTEGER`);
  await db.exec(`ALTER TABLE ransomware_status ADD COLUMN IF NOT EXISTS zero_streak INTEGER DEFAULT 0`);

  // Hardening audit reported by the agent; scored on read so the weighting can
  // change without a re-collection.
  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS audit_json TEXT DEFAULT ''`);
  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS audit_at TIMESTAMPTZ`);

  // Per-user customer scoping. A user with NO rows here sees everything (that is
  // the historical behaviour, so existing admins are unaffected); a user WITH
  // rows is restricted to exactly those customers.
  await db.exec(`
    CREATE TABLE IF NOT EXISTS user_customers (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      PRIMARY KEY (user_id, customer_id)
    );
  `);
  await db.exec(`CREATE INDEX IF NOT EXISTS idx_user_customers_user ON user_customers(user_id)`);

  // Agent self-update switch. On a link that trickles, the update download runs
  // inside the scheduled task and blocks the metrics cadence, so the host looks
  // OFFLINE. Turning this off makes the backend report each agent's own version
  // as the latest, which stops the download attempts immediately.
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS agent_auto_update INTEGER DEFAULT 1`);

  // Metric scheduler interval (minutes) pushed to agents; they reschedule to it.
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS metric_interval INTEGER DEFAULT 1`);

  // Automatic ban of brute-force / DoS source IPs. Off by default. The allowlist
  // and the built-in private/reserved guard ensure own/local networks are never
  // banned. autoban_minutes 0 = permanent (until manually unblocked).
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS autoban_enabled INTEGER DEFAULT 0`);
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS autoban_threshold INTEGER DEFAULT 30`);
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS autoban_minutes INTEGER DEFAULT 1440`);
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS autoban_allowlist TEXT DEFAULT ''`);
  // Min distinct accounts for a ban: below this it's treated as a broken client
  // (e.g. an employee's stale password), not a spray — and is never auto-banned.
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS autoban_min_accounts INTEGER DEFAULT 3`);
  // Detection window (minutes): failures are counted over the last N minutes.
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS autoban_window_minutes INTEGER DEFAULT 60`);
  // Usernames that are never legitimate (administrator/guest/...) — a hammer on
  // one of these is an attack even from a single source against a single server.
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS autoban_bad_accounts TEXT`);
  // Real staff accounts whose broken clients must never trigger a ban.
  await db.exec(`ALTER TABLE telegram_config ADD COLUMN IF NOT EXISTS autoban_protected_accounts TEXT DEFAULT ''`);

  // Active/expired IP blocks (firewall rules pushed to agents). auto=1 means the
  // block was placed by the auto-ban engine; expires_at NULL = permanent.
  await db.exec(`
    CREATE TABLE IF NOT EXISTS ip_blocks (
      id SERIAL PRIMARY KEY,
      ip TEXT NOT NULL,
      server_id INTEGER REFERENCES servers(id) ON DELETE CASCADE,
      customer_id INTEGER,
      reason TEXT DEFAULT '',
      auto INTEGER DEFAULT 0,
      requested_by TEXT DEFAULT '',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      expires_at TIMESTAMPTZ,
      unblocked_at TIMESTAMPTZ
    );
  `);
  await db.exec(`CREATE INDEX IF NOT EXISTS idx_ipblocks_active ON ip_blocks(server_id, ip) WHERE unblocked_at IS NULL`);
  await db.exec(`CREATE INDEX IF NOT EXISTS idx_ipblocks_expiry ON ip_blocks(expires_at) WHERE unblocked_at IS NULL`);

  // Asset inventory: hardware snapshot (one row per server) + installed
  // software (replaced on each daily agent report).
  await db.exec(`
    CREATE TABLE IF NOT EXISTS server_hardware (
      server_id INTEGER PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
      manufacturer TEXT DEFAULT '',
      model TEXT DEFAULT '',
      serial TEXT DEFAULT '',
      os_caption TEXT DEFAULT '',
      os_version TEXT DEFAULT '',
      os_build TEXT DEFAULT '',
      cpu TEXT DEFAULT '',
      cpu_cores INTEGER DEFAULT 0,
      cpu_logical INTEGER DEFAULT 0,
      ram_gb DOUBLE PRECISION DEFAULT 0,
      disks_json TEXT DEFAULT '[]',
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS inventory_software (
      id SERIAL PRIMARY KEY,
      server_id INTEGER REFERENCES servers(id) ON DELETE CASCADE,
      name TEXT DEFAULT '',
      version TEXT DEFAULT '',
      publisher TEXT DEFAULT '',
      installed_on TEXT DEFAULT ''
    );

    CREATE INDEX IF NOT EXISTS idx_inv_soft_server ON inventory_software(server_id, name);
  `);
  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS inventory_at TIMESTAMPTZ`);
  // Windows patch status (collected with inventory).
  await db.exec(`ALTER TABLE server_hardware ADD COLUMN IF NOT EXISTS last_patch_date DATE`);
  await db.exec(`ALTER TABLE server_hardware ADD COLUMN IF NOT EXISTS hotfixes_json TEXT DEFAULT '[]'`);

  // Top-processes snapshot (replaced on each agent report) — "what's loading it".
  await db.exec(`
    CREATE TABLE IF NOT EXISTS process_snapshot (
      id SERIAL PRIMARY KEY,
      server_id INTEGER REFERENCES servers(id) ON DELETE CASCADE,
      name TEXT DEFAULT '',
      pid INTEGER DEFAULT 0,
      cpu_pct DOUBLE PRECISION DEFAULT 0,
      mem_mb DOUBLE PRECISION DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_proc_server ON process_snapshot(server_id);
  `);
  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS processes_at TIMESTAMPTZ`);
  // Free-text name shown to humans. hostname stays the identity registration
  // matches on; renaming used to overwrite it, which orphaned a record.
  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS display_name TEXT`);
  // The machine's Windows MachineGuid. Identity that survives a rename, an
  // agent reinstall and a lost config - hostname is only an attribute.
  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS agent_uid TEXT`);
  await db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_servers_agent_uid ON servers(agent_uid) WHERE agent_uid IS NOT NULL`);

  // User-defined Event Log triggers: alert when a specific Event ID appears
  // (e.g. 6008 unexpected shutdown, 55 NTFS corruption, 7 disk bad block).
  await db.exec(`
    CREATE TABLE IF NOT EXISTS event_triggers (
      id SERIAL PRIMARY KEY,
      event_id INTEGER NOT NULL,
      log_name TEXT DEFAULT 'System',
      source_match TEXT DEFAULT '',
      label TEXT DEFAULT '',
      severity TEXT DEFAULT 'warning' CHECK(severity IN ('info','warning','critical')),
      enabled INTEGER DEFAULT 1,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  // Public per-customer status page: unguessable token + on/off toggle.
  await db.exec(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS status_token TEXT`);
  await db.exec(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS status_enabled INTEGER DEFAULT 0`);
  await db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_status_token ON customers(status_token) WHERE status_token IS NOT NULL`);

  // Allow the manual "block IP" command type.
  await db.exec(`ALTER TABLE server_commands DROP CONSTRAINT IF EXISTS server_commands_ctype_check`);
  await db.exec(`ALTER TABLE server_commands ADD CONSTRAINT server_commands_ctype_check CHECK (ctype IN ('reboot','restart_service','block_ip','uninstall_agent','force_update','unblock_ip','kill_process','isolate_host','unisolate_host','defender_scan','send_diag','wu_scan','install_updates'))`);

  // Domain PC inventory ("getcfg"). Workstations are NOT servers: they are not
  // monitored, alerted on, or given commands - this is a configuration snapshot
  // of the desktop fleet, collected by a GPO logon/scheduled script and relayed
  // in. Kept in its own table so hundreds of PCs never dilute the server views.
  //
  // Identity is agent_uid (Windows MachineGuid), the same lesson learned for
  // servers: hostname is renamed and re-imaged far too freely to be a key. A
  // desktop fleet is usually deployed from one image, so a clone that was not
  // sysprepped shares its MachineGuid - clone_of records the collision instead
  // of letting two machines quietly overwrite one row.
  await db.exec(`
    CREATE TABLE IF NOT EXISTS workstations (
      id SERIAL PRIMARY KEY,
      agent_uid TEXT,
      hostname TEXT DEFAULT '',
      customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      ad_domain TEXT DEFAULT '',
      ad_ou TEXT DEFAULT '',
      ad_site TEXT DEFAULT '',
      manufacturer TEXT DEFAULT '',
      model TEXT DEFAULT '',
      serial TEXT DEFAULT '',
      chassis TEXT DEFAULT '',
      os_caption TEXT DEFAULT '',
      os_version TEXT DEFAULT '',
      os_build TEXT DEFAULT '',
      cpu TEXT DEFAULT '',
      cpu_cores INTEGER DEFAULT 0,
      cpu_logical INTEGER DEFAULT 0,
      ram_gb DOUBLE PRECISION DEFAULT 0,
      disks_json TEXT DEFAULT '[]',
      monitors_json TEXT DEFAULT '[]',
      ip TEXT DEFAULT '',
      mac TEXT DEFAULT '',
      last_user TEXT DEFAULT '',
      last_boot TIMESTAMPTZ,
      last_patch_date DATE,
      hotfixes_json TEXT DEFAULT '[]',
      clone_of INTEGER,
      relay_host TEXT DEFAULT '',
      collected_at TIMESTAMPTZ,
      first_seen TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    -- Unique on the PAIR (uid, serial), not uid alone: a non-sysprepped clone
    -- shares the uid but has its own serial, so the pair keeps them as separate
    -- rows. COALESCE folds two indistinguishable blank-serial machines into one.
    -- The earlier build shipped a UNIQUE index on uid alone; drop it so a clone
    -- can be stored (CREATE IF NOT EXISTS would not replace the unique variant).
    DROP INDEX IF EXISTS idx_ws_uid;
    -- The hostname is part of it because filler serials are shared by clones.
    DROP INDEX IF EXISTS idx_ws_uid_serial;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_ws_uid_serial_host ON workstations(agent_uid, (COALESCE(serial,'')), (LOWER(hostname))) WHERE agent_uid IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_ws_uid ON workstations(agent_uid) WHERE agent_uid IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_ws_customer ON workstations(customer_id);
    CREATE INDEX IF NOT EXISTS idx_ws_hostname ON workstations(LOWER(hostname));

    CREATE TABLE IF NOT EXISTS workstation_software (
      id SERIAL PRIMARY KEY,
      workstation_id INTEGER REFERENCES workstations(id) ON DELETE CASCADE,
      name TEXT DEFAULT '',
      version TEXT DEFAULT '',
      publisher TEXT DEFAULT '',
      installed_on TEXT DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_ws_soft ON workstation_software(workstation_id, name);
  `);
  // A server can be marked as the inventory relay: the agent on it reads the
  // GPO drop folder (relay_drop, a local path shared as the SMB drop) and
  // forwards the PC configs it finds. One outward connection for the whole site.
  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS is_relay INTEGER DEFAULT 0`);
  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS relay_drop TEXT DEFAULT ''`);

  // Disk fill forecast per volume, recomputed hourly from the metrics history
  // (see services/diskForecastService). Served straight from here: the fit over
  // a fortnight of samples is too heavy to run per page load.
  await db.exec(`
    CREATE TABLE IF NOT EXISTS disk_forecasts (
      server_id INTEGER REFERENCES servers(id) ON DELETE CASCADE,
      drive TEXT NOT NULL,
      status TEXT DEFAULT 'insufficient',
      total_gb DOUBLE PRECISION,
      used_gb DOUBLE PRECISION,
      free_gb DOUBLE PRECISION,
      rate_gb_day DOUBLE PRECISION,
      days_to_full DOUBLE PRECISION,
      r2 DOUBLE PRECISION,
      points INTEGER DEFAULT 0,
      computed_at TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (server_id, drive)
    );
  `);

  // Windows Update: what each host has pending (replaced on every scan) and
  // the install jobs requested from the panel. Its command types live in the
  // single server_commands_ctype_check above: a second, narrower copy of that
  // constraint is re-applied on every start and fails once newer rows exist.
  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS wu_scan_at TIMESTAMPTZ`);
  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS wu_error TEXT DEFAULT ''`);
  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS wu_error_at TIMESTAMPTZ`);
  await db.exec(`ALTER TABLE servers ADD COLUMN IF NOT EXISTS wu_reboot_required INTEGER DEFAULT 0`);
  await db.exec(`
    CREATE TABLE IF NOT EXISTS windows_updates (
      server_id INTEGER REFERENCES servers(id) ON DELETE CASCADE,
      update_id TEXT NOT NULL,
      title TEXT DEFAULT '',
      kb TEXT DEFAULT '',
      severity TEXT DEFAULT '',
      categories TEXT DEFAULT '',
      size_mb DOUBLE PRECISION,
      downloaded INTEGER DEFAULT 0,
      security INTEGER DEFAULT 0,
      preview INTEGER DEFAULT 0,
      upgrade INTEGER DEFAULT 0,
      PRIMARY KEY (server_id, update_id)
    );
    CREATE TABLE IF NOT EXISTS update_jobs (
      id SERIAL PRIMARY KEY,
      server_id INTEGER REFERENCES servers(id) ON DELETE CASCADE,
      scope TEXT NOT NULL,
      ids_json TEXT DEFAULT '[]',
      reboot INTEGER DEFAULT 0,
      run_at TIMESTAMPTZ NOT NULL,
      status TEXT DEFAULT 'scheduled' CHECK(status IN ('scheduled','queued','running','done','failed','cancelled')),
      command_id INTEGER,
      window_id INTEGER,
      summary TEXT DEFAULT '',
      result_json TEXT,
      created_by TEXT DEFAULT '',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      queued_at TIMESTAMPTZ,
      started_at TIMESTAMPTZ,
      finished_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_update_jobs_open ON update_jobs(status, run_at);
  `);

  // Repeating alerts folded into one row: a counter, the time of the latest
  // occurrence and the Telegram message that gets edited instead of resent.
  await db.exec(`ALTER TABLE alerts ADD COLUMN IF NOT EXISTS group_key TEXT`);
  await db.exec(`ALTER TABLE alerts ADD COLUMN IF NOT EXISTS repeat_count INTEGER DEFAULT 1`);
  await db.exec(`ALTER TABLE alerts ADD COLUMN IF NOT EXISTS last_at TIMESTAMPTZ`);
  await db.exec(`ALTER TABLE alerts ADD COLUMN IF NOT EXISTS tg_message_id BIGINT`);
  await db.exec(`CREATE INDEX IF NOT EXISTS idx_alerts_group ON alerts(group_key, created_at DESC) WHERE group_key IS NOT NULL`);

  // Physical disk health (SMART) per drive, replaced on every health report.
  // Virtual and USB disks are filtered out by the backend (lib/diskSmart).
  await db.exec(`
    CREATE TABLE IF NOT EXISTS disk_smart (
      server_id INTEGER REFERENCES servers(id) ON DELETE CASCADE,
      disk_key TEXT NOT NULL,
      model TEXT DEFAULT '',
      serial TEXT DEFAULT '',
      media TEXT,
      bus TEXT,
      size_gb INTEGER,
      health TEXT DEFAULT 'unknown',
      op_status TEXT DEFAULT '',
      predict_failure INTEGER DEFAULT 0,
      temperature INTEGER,
      temperature_max INTEGER,
      wear INTEGER,
      power_on_hours INTEGER,
      read_errors_unc BIGINT,
      write_errors_unc BIGINT,
      raid INTEGER DEFAULT 0,
      level INTEGER DEFAULT 0,
      reasons TEXT DEFAULT '',
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (server_id, disk_key)
    );
  `);

  await db.exec(`ALTER TABLE disk_smart ADD COLUMN IF NOT EXISTS missing_since TIMESTAMPTZ`);

  console.log('PostgreSQL schema initialized');
}

module.exports = { initSchema };
