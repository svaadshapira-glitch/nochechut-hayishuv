-- נוכחות היישוב — סכמה ראשונית
-- Multi-tenant: כל הנתונים משויכים ל-organization (יישוב / ועד).

create table organizations (
  id          serial primary key,
  name        text not null,
  slug        text not null unique,
  timezone    text not null default 'Asia/Jerusalem',
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

create table offices (
  id                 serial primary key,
  org_id             int not null references organizations(id) on delete cascade,
  name               text not null,
  address            text not null default '',
  lat                double precision not null check (lat between -90 and 90),
  lng                double precision not null check (lng between -180 and 180),
  radius_m           int not null default 100 check (radius_m between 10 and 5000),
  max_accuracy_m     int not null default 100 check (max_accuracy_m between 5 and 1000),
  trusted_ips        text[] not null default '{}',
  require_trusted_ip boolean not null default false,
  active             boolean not null default true,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index offices_org_idx on offices(org_id);

create table users (
  id                    serial primary key,
  org_id                int references organizations(id) on delete cascade,
  full_name             text not null,
  username              text not null,
  password_hash         text not null,
  role                  text not null check (role in ('super_admin','admin','employee')),
  job_title             text not null default '',
  phone                 text not null default '',
  active                boolean not null default true,
  must_change_password  boolean not null default false,
  token_version         int not null default 0,
  last_login_at         timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  check (role = 'super_admin' or org_id is not null)
);
create unique index users_username_uq on users (lower(username));
create index users_org_idx on users(org_id);

-- אתגר חד-פעמי לכל פעולת דיווח (מונע שידור חוזר של בקשה מוקלטת)
create table attendance_nonces (
  nonce       text primary key,
  user_id     int not null references users(id) on delete cascade,
  action      text not null check (action in ('start','end')),
  issued_at   timestamptz not null default now(),
  expires_at  timestamptz not null,
  used_at     timestamptz
);
create index attendance_nonces_exp_idx on attendance_nonces(expires_at);

create table shifts (
  id                bigserial primary key,
  org_id            int not null references organizations(id),
  user_id           int not null references users(id),
  office_id         int references offices(id),
  -- זמני השרת בלבד
  start_at          timestamptz not null,
  end_at            timestamptz,
  -- מיקום כניסה (נאסף רק ברגע הדיווח)
  start_lat         double precision,
  start_lng         double precision,
  start_accuracy_m  double precision,
  start_distance_m  double precision,
  start_verified    boolean not null default false,
  start_flags       jsonb not null default '[]',
  start_meta        jsonb not null default '{}',   -- ip, user agent, client time
  -- מיקום יציאה
  end_lat           double precision,
  end_lng           double precision,
  end_accuracy_m    double precision,
  end_distance_m    double precision,
  end_verified      boolean not null default false,
  end_flags         jsonb not null default '[]',
  end_meta          jsonb not null default '{}',
  suspicious        boolean not null default false,
  reviewed_by       int references users(id),
  reviewed_at       timestamptz,
  source            text not null default 'gps' check (source in ('gps','manual')),
  edited            boolean not null default false,
  note              text not null default '',
  deleted_at        timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  check (end_at is null or end_at > start_at)
);
-- אין שתי משמרות פתוחות לאותו עובד — נאכף ברמת מסד הנתונים
create unique index shifts_one_open_per_user on shifts(user_id) where end_at is null and deleted_at is null;
create index shifts_org_start_idx on shifts(org_id, start_at);
create index shifts_user_start_idx on shifts(user_id, start_at);

-- כל ניסיון דיווח (כולל נדחים) — לזיהוי ניסיונות זיוף
create table location_attempts (
  id          bigserial primary key,
  org_id      int not null references organizations(id),
  user_id     int not null references users(id),
  action      text not null,
  accepted    boolean not null,
  code        text not null,
  lat         double precision,
  lng         double precision,
  accuracy_m  double precision,
  distance_m  double precision,
  flags       jsonb not null default '[]',
  ip          text,
  created_at  timestamptz not null default now()
);
create index location_attempts_org_idx on location_attempts(org_id, created_at desc);

-- יומן שינויים בלתי ניתן לעריכה
create table audit_log (
  id          bigserial primary key,
  org_id      int references organizations(id),
  actor_id    int references users(id),
  actor_name  text not null,
  entity      text not null,
  entity_id   text,
  action      text not null,
  before      jsonb,
  after       jsonb,
  reason      text,
  ip          text,
  created_at  timestamptz not null default now()
);
create index audit_log_org_idx on audit_log(org_id, created_at desc);

create function audit_log_immutable() returns trigger language plpgsql as $$
begin
  raise exception 'audit_log is append-only';
end $$;
create trigger audit_log_no_update before update or delete on audit_log
  for each row execute function audit_log_immutable();
