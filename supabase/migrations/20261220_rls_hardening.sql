-- Enable Row Level Security on all premiere tables.
-- No policies are granted to anon or authenticated roles (default deny);
-- server-side API routes access these tables exclusively via service_role.
alter table if exists screenings enable row level security;
alter table if exists room_messages enable row level security;
alter table if exists host_actions enable row level security;
