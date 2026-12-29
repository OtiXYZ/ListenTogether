import { sql } from "drizzle-orm";
import { check, sqliteTable, text, integer, uniqueIndex, index, primaryKey } from "drizzle-orm/sqlite-core";

export const sessions = sqliteTable("sessions", {
  sidHash: text("sid_hash").primaryKey(),
  username: text("username").notNull(),
  expiresAt: integer("expires_at").notNull(),
  lastSeen: integer("last_seen").notNull(),
}, (table) => [index("sessions_presence_idx").on(table.lastSeen), index("sessions_expiry_idx").on(table.expiresAt)]);

export const smartPlaylists = sqliteTable("smart_playlists", {
  username: text("username").notNull(),
  id: text("id").notNull(),
  ruleJson: text("rule_json").notNull(),
  revision: integer("revision").notNull(),
}, table => [primaryKey({ columns: [table.username, table.id] })]);

export const userPlaylists = sqliteTable("user_playlists", {
  id: text("id").primaryKey(),
  username: text("username").notNull(),
  platform: text("platform").notNull(),
  sourceId: text("source_id").notNull(),
  name: text("name").notNull(),
  dataJson: text("data_json").notNull(),
  updatedAt: integer("updated_at").notNull(),
  refreshOnOpen: integer("refresh_on_open", { mode: "boolean" }).notNull().default(false),
}, (table) => [uniqueIndex("user_playlists_owner_source_idx").on(table.username, table.platform, table.sourceId)]);

export const playlistImportJobs = sqliteTable("playlist_import_jobs", {
  id: text("id").primaryKey(),
  username: text("username").notNull(),
  input: text("input").notNull(),
  status: text("status", { enum: ["queued", "running", "succeeded", "failed"] }).notNull(),
  leaseToken: text("lease_token"),
  leaseUntil: integer("lease_until"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
  playlistId: text("playlist_id"),
  playlistName: text("playlist_name"),
  importedCount: integer("imported_count"),
  total: integer("total"),
  partial: integer("partial"),
  refreshOnOpen: integer("refresh_on_open", { mode: "boolean" }),
  error: text("error"),
}, (table) => [
  check("playlist_import_jobs_status_check", sql`${table.status} IN ('queued', 'running', 'succeeded', 'failed')`),
  index("playlist_import_jobs_owner_idx").on(table.username, table.createdAt),
  index("playlist_import_jobs_lease_idx").on(table.status, table.leaseUntil, table.createdAt),
  uniqueIndex("playlist_import_jobs_pending_source_idx").on(table.username, table.input).where(sql`${table.status} IN ('queued', 'running')`),
]);

export const userAccounts = sqliteTable("user_accounts", {
  username: text("username").primaryKey(),
  createdAt: integer("created_at").notNull(),
  lastRenamedAt: integer("last_renamed_at").notNull().default(0),
  signupClientHash: text("signup_client_hash"),
});

export const accountPasswords = sqliteTable("account_passwords", {
  username: text("username").primaryKey(),
  passwordHash: text("password_hash").notNull(),
});

export const accountPasswordAttempts = sqliteTable("account_password_attempts", {
  username: text("username").primaryKey(),
  windowStartedAt: integer("window_started_at").notNull(),
  attempts: integer("attempts").notNull(),
});

export const accountDevices = sqliteTable("account_devices", {
  username: text("username").notNull(),
  clientHash: text("client_hash").notNull(),
}, (table) => [uniqueIndex("account_devices_username_client_idx").on(table.username, table.clientHash)]);

export const retiredNames = sqliteTable("retired_names", {
  username: text("username").primaryKey(),
  retiredAt: integer("retired_at").notNull(),
});

export const songRecognitionQuota = sqliteTable("song_recognition_quota", {
  day: integer("day").notNull(),
  account: text("account").notNull(),
  minute: integer("minute").notNull(),
  attempts: integer("attempts").notNull(),
}, (table) => [primaryKey({ columns: [table.day, table.account, table.minute] })]);

export const registrationThrottle = sqliteTable("registration_throttle", {
  clientHash: text("client_hash").primaryKey(),
  lastRegisteredAt: integer("last_registered_at").notNull(),
});

export const userProfiles = sqliteTable("user_profiles", {
  username: text("username").primaryKey(),
  avatarJson: text("avatar_json").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const userLibrary = sqliteTable("user_library", {
  username: text("username").primaryKey(),
  favoritesJson: text("favorites_json").notNull().default("[]"),
  historyJson: text("history_json").notNull().default("[]"),
  soloListensJson: text("solo_listens_json").notNull().default("[]"),
});

export const accountListeningStats = sqliteTable("account_listening_stats", {
  username: text("username").primaryKey(),
  legacyMs: integer("legacy_ms").notNull().default(0),
  archivedMs: integer("archived_ms").notNull().default(0),
  retainedFrom: integer("retained_from").notNull().default(0),
});

export const accountListeningMinutes = sqliteTable("account_listening_minutes", {
  username: text("username").notNull(),
  minute: integer("minute").notNull(),
  intervalsJson: text("intervals_json").notNull(),
  listenedMs: integer("listened_ms").notNull(),
}, table => [
  primaryKey({ columns: [table.username, table.minute] }),
  index("account_listening_minutes_age_idx").on(table.minute),
  check("account_listening_minutes_duration_check", sql`${table.listenedMs} >= 0 AND ${table.listenedMs} <= 60000`),
]);

export const room = sqliteTable("room", {
  id: text("id").primaryKey(),
  revision: integer("revision").notNull(),
  stateJson: text("state_json").notNull(),
});

export const privateRooms = sqliteTable("private_rooms", {
  id: text("id").notNull().primaryKey().references(() => room.id, { onDelete: "cascade" }),
  codeHash: text("code_hash").notNull(),
  lastActiveAt: integer("last_active_at").notNull(),
}, (table) => [
  uniqueIndex("private_rooms_code_hash_unique").on(table.codeHash),
  index("private_rooms_activity_idx").on(table.lastActiveAt),
]);

export const privateRoomSessions = sqliteTable("private_room_sessions", {
  sidHash: text("sid_hash").notNull().primaryKey().references(() => sessions.sidHash, { onDelete: "cascade" }),
  roomId: text("room_id").notNull().references(() => privateRooms.id, { onDelete: "cascade" }),
}, (table) => [index("private_room_sessions_room_idx").on(table.roomId)]);

export const roomRecapTracks = sqliteTable("room_recap_tracks", {
  roomId: text("room_id").notNull().references(() => privateRooms.id, { onDelete: "cascade" }),
  sequence: integer("sequence").notNull(),
  sessionStartedAt: integer("session_started_at").notNull(),
  sessionId: integer("session_id").notNull(),
  ordinal: integer("ordinal").notNull(),
  startedAt: integer("started_at").notNull(),
  trackJson: text("track_json").notNull(),
}, table => [primaryKey({ columns: [table.roomId, table.sequence] })]);

export const siteNotices = sqliteTable("site_notices", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  requestId: text("request_id").notNull().unique(),
  title: text("title").notNull(),
  content: text("content").notNull(),
  documentJson: text("document_json"),
  category: text("category").notNull(),
  publishedAt: integer("published_at").notNull(),
  expiresAt: integer("expires_at"),
  withdrawnAt: integer("withdrawn_at"),
}, table => [index("site_notices_live").on(table.withdrawnAt,table.id)]);

export const noticeReceipts = sqliteTable("notice_receipts", {
  noticeId: integer("notice_id").notNull().references(() => siteNotices.id),
  username: text("username").notNull(),
  deliveredAt: integer("delivered_at").notNull(),
  readAt: integer("read_at"),
  confirmedAt: integer("confirmed_at"),
}, table => [
  primaryKey({ columns: [table.noticeId, table.username] }),
  index("notice_receipts_user").on(table.username),
]);

export const panelOperator = sqliteTable("panel_operator", {
  id: integer("id").primaryKey().notNull(),
  name: text("name"),
  verifier: text("verifier"),
  setupHash: text("setup_hash"),
  setupUntil: integer("setup_until"),
}, t => [
  check("single_panel_operator",sql`${t.id}=1`),
  check("panel_operator_state",sql`(${t.name} is not null and ${t.verifier} is not null and ${t.setupHash} is null and ${t.setupUntil} is null)
      or (${t.name} is null and ${t.verifier} is null and ${t.setupHash} is not null and ${t.setupUntil} is not null)`),
]);
