-- Copies the Go bot's data into the TypeScript bot's tables. It only reads the
-- Go tables, and any failure, such as a second run, changes nothing. Both bots
-- must use one database.
--
-- 1. Stop the Go bot, which ends its open voice sessions.
-- 2. Start the TypeScript bot, which makes its tables. A warning or a panel save
--    made on it before step 3 can make the copy fail.
--    A Winged Aviator role taken by hand before step 4 comes back.
-- 3. psql "$BOT_DB_DSN" -v ON_ERROR_STOP=1 -f cutover.sql
-- 4. Restart the TypeScript bot, which reads the hubs when it starts.
--
-- Rows keep their Go IDs. A warning notice's Remove button names its warning by
-- ID, and hub change logs name their hub. Each sequence goes on from the Go
-- one, so no new row takes an ID that a deleted row had.

begin;

-- Warnings

insert into bot.warnings (id, member_id, moderator_id, channel_id, message_id, reason, created_at)
overriding system value
select id, member_id, moderator_id, channel_id, nullif(message_id, ''), reason, created_at
from public.warnings;

select setval(pg_get_serial_sequence('bot.warnings', 'id'), last_value, is_called)
from public.warnings_id_seq;

-- Settings

insert into bot.immune_roles (role_ids, version)
select role_ids, version from public.warning_immune_roles;

insert into bot.moderator_roles (role_ids, version)
select moderator_role_ids, version from public.guild_settings;

-- Go stores '' for a rank with no role, and NULL for a Discharged role never
-- saved, which means the role ID in code.
insert into bot.rank_roles (ranks, discharged_role_id, version)
select
  (select coalesce(jsonb_object_agg(key, value), '{}') from jsonb_each_text(roles) where value <> ''),
  nullif(coalesce(discharged_role_id, '437749895785480193'), ''),
  version
from public.rank_roles;

insert into bot.foxhole_group (group_id, version)
select foxhole_group_id, version from public.forum_groups;

-- Hubs and their open channels

insert into bot.hubs (id, version, channel_id, base_string, permission_source, moderator_role_ids,
  user_limit, bitrate, delete_delay_minutes, enabled, renaming_allowed, locking_allowed)
overriding system value
select id, version, hub_channel_id, base_string, permission_source,
  array(select jsonb_array_elements_text(moderator_role_ids)),
  user_limit, bitrate, delete_delay_minutes, enabled, renaming_allowed, locking_allowed
from public.hubs;

select setval(pg_get_serial_sequence('bot.hubs', 'id'), last_value, is_called)
from public.hubs_id_seq;

insert into bot.spawned_channels (channel_id, hub_id, number, owner_id, locked_by, lock_notice_id)
select channel_id, hub_id, number, nullif(owner_user_id, ''), locker_user_id, lock_notice_message_id
from public.spawned_channels;

-- The change log of the settings and hubs above. The diffs of the immune roles
-- and the rank roles have other keys in Go.

insert into bot.change_log (id, hub_id, forum_user_id, forum_username, at, action, diff)
overriding system value
select id, hub_id, forum_user_id, forum_username, at,
  case action
    when 'moderators' then 'moderator_roles'
    when 'warning_immune_roles' then 'immune_roles'
    when 'rank_roles' then 'rank_roles'
    when 'forum_groups' then 'foxhole_group'
    else action || '_hub'
  end,
  case action
    when 'warning_immune_roles' then jsonb_build_object('immune_roles', diff -> 'warning_immune_roles')
    when 'rank_roles' then (
      select jsonb_object_agg(
        case key when 'discharged_role' then 'discharged' else replace(key, 'rank_role_', '') end, value)
      from jsonb_each(diff)
    )
    when 'forum_groups' then diff - 'joiners_groups'
    else diff
  end
from public.change_log
where action in ('create', 'register', 'update', 'remove', 'moderators', 'warning_immune_roles', 'rank_roles')
  or (action = 'forum_groups' and diff ? 'foxhole_group');

select setval(pg_get_serial_sequence('bot.change_log', 'id'), last_value, is_called)
from public.change_log_id_seq;

-- Foxhole. The Go column approved holds the External approval.

insert into bot.foxhole_records (member_id, note, approved_internal, approved_external,
  display_name, username, updated_at)
select member_id, note, approved_internal, approved, last_display_name, last_username, updated_at
from public.foxhole_records
where note <> '' or approved_internal or approved;

-- An approval logged before approvals named a role was External.
insert into bot.foxhole_log (id, forum_user_id, forum_username, at, action, members, note)
overriding system value
select id, forum_user_id, forum_username, at, action,
  (
    select jsonb_agg(
      jsonb_build_object('id', m -> 'id', 'displayName', m -> 'display_name', 'username', m -> 'username')
      || case action
        when 'note' then '{}'
        else jsonb_build_object('roles', coalesce(nullif(m -> 'roles', 'null'), '["external"]'))
      end
      order by place)
    from jsonb_array_elements(coalesce(diff -> 'members', jsonb_build_array(diff -> 'member')))
      with ordinality as t (m, place)
  ),
  diff -> 'note'
from public.foxhole_change_log
where report is null;

-- An action that a restart or a partial member list cut off has no outcome
-- here. Left out, since a report has no place for them: troopers with no Discord
-- account, and an add's pasted lines that matched nobody.
insert into bot.foxhole_reports (id, kind, roles, unit, forum_user_id, forum_username,
  started_at, ended_at, outcome, stopped_by, members)
overriding system value
select id, action,
  case
    when action = 're_add' then '{internal,external}'
    when action = 'roster_add' then '{internal}'
    when diff ->> 'scope' = 'both' then '{external,internal}'
    else array[coalesce(diff ->> 'scope', diff ->> 'role')]
  end,
  diff ->> 'unit', forum_user_id, forum_username, at, (diff ->> 'ended_at')::timestamptz,
  case when diff ->> 'outcome' in ('done', 'stopped') then diff ->> 'outcome' end,
  diff #>> '{stopped_by,username}',
  (
    select coalesce(
      jsonb_agg(
        jsonb_strip_nulls(jsonb_build_object(
          'id', m -> 'id',
          'displayName', coalesce(nullif(m ->> 'display_name', ''), m ->> 'trooper', ''),
          'username', m -> 'username',
          'role', m -> 'role',
          'result', result,
          'skip', case m ->> 'skip' when 'not-in-server' then 'left' else m ->> 'skip' end,
          'failure', m -> 'failure',
          'approvalCleared', m -> 'approval_cleared'
        ))
        order by list, place),
      '[]')
    from (values
      (1, 'changed', diff -> 'changed'),
      (2, 'skipped', diff -> 'skipped'),
      (3, 'failed', diff -> 'failed'),
      (4, 'pending', diff -> 'not_attempted')
    ) as results (list, result, members)
    cross join jsonb_array_elements(coalesce(nullif(members, 'null'), '[]'))
      with ordinality as t (m, place)
    where m ->> 'id' <> ''
  )
from public.foxhole_change_log
where report is not null;

select setval(pg_get_serial_sequence('bot.foxhole_log', 'id'), last_value, is_called),
  setval(pg_get_serial_sequence('bot.foxhole_reports', 'id'), last_value, is_called)
from public.foxhole_change_log_id_seq;

-- Winged aviators. The TypeScript bot recorded everyone who holds a role when it
-- started. A discharged winged aviator holds none, so only the Go row keeps
-- their status.

insert into bot.winged_aviators (role_id, member_id)
select role_id, user_id from public.winged_aviators
on conflict do nothing;

-- Metrics. The TypeScript bot has collected some rows of its own by now, and
-- its hourly job recomputes the weeks with the copied ones.

insert into bot.metric_messages (message_id, user_id, category_id, sent_at, addressed_ids)
select message_id, user_id, category_id, sent_at, addressed_ids
from public.metric_messages
on conflict do nothing;

insert into bot.metric_voice_sessions (user_id, channel_id, category_id, role_ids, started_at, ended_at)
select user_id, channel_id, category_id, role_ids, started_at, ended_at
from public.metric_voice_sessions old
where ended_at is not null
  and not exists (
    select from bot.metric_voice_sessions new
    where new.user_id = old.user_id and new.started_at = old.started_at
      and new.channel_id = old.channel_id
  );

insert into bot.metric_member_events (user_id, kind, at)
select user_id, kind, at from public.metric_member_events
on conflict do nothing;

insert into bot.metric_weeks (week, category_id, messages, voice_seconds, voice_people, active)
select week, category_id, messages, voice_seconds, voice_people, active
from public.metric_weeks
on conflict do nothing;

update bot.metric_state new
set started_at = least(new.started_at, old.started_at)
from public.metric_state old;

commit;
