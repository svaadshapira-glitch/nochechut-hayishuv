-- כניסה בקישור אישי (ללא סיסמה) לעובדים
alter table users add column link_login boolean not null default false;

create table login_links (
  id          bigserial primary key,
  user_id     int not null references users(id) on delete cascade,
  token_hash  text not null unique,
  code_hash   text not null,
  created_by  int references users(id),
  expires_at  timestamptz not null,
  uses        int not null default 0,
  max_uses    int not null default 3,
  revoked_at  timestamptz,
  created_at  timestamptz not null default now()
);
create index login_links_code_idx on login_links(code_hash) where revoked_at is null;
