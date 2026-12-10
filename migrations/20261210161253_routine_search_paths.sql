-- SPDX-License-Identifier: AGPL-3.0-only
-- Carriage admission resolves only catalogue routines and operators. Its
-- application relations are already qualified; retain row_security = off.
alter function public.ops_carry_may_join(text) set search_path = pg_catalog;

-- The shared invoker trigger has one fixed path. Link conformance checks
-- this exact configuration alongside its body and trigger arguments.
alter function public.refuse_immutable_columns() set search_path = pg_catalog, public;
