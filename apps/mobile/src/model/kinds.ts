/**
 * Device kinds.
 *
 * A host's kind is the first rule whose case-insensitive regex matches
 * "<visible name> <technical name> <template names joined by space>"; anything
 * unmatched is OTHER_KIND. Both names are searched because Zabbix sites often
 * carry the useful vocabulary in the technical name (`edge-rtr-01`) while the
 * visible name is prose ("Edge router"), and shipped rules such as `-rtr`,
 * `swx` and `stl-` are written against technical names. The rules are user
 * data - config/kinds.json ships the defaults and the app lets people edit
 * them - so nothing here may throw on bad input.
 */
import type { Host } from '@allclear/zabbix-client';
import kindsFile from '../../../../config/kinds.json';
import type { KindRule } from './types';
import { OTHER_KIND } from './types';

/** Default kind rules shipped with the app (config/kinds.json). */
export const DEFAULT_KINDS: KindRule[] = kindsFile.kinds.map((r) => ({
  kind: r.kind,
  pattern: r.pattern,
}));

export interface CompiledKind {
  kind: string;
  re: RegExp;
}

/**
 * Compile rules once. Invalid regexes are skipped (never throw on user
 * input); so are blank patterns, which would otherwise match every host.
 */
export function compileKinds(rules: KindRule[]): CompiledKind[] {
  const out: CompiledKind[] = [];
  for (const rule of rules) {
    if (typeof rule.pattern !== 'string' || rule.pattern.trim() === '') continue;
    try {
      out.push({ kind: rule.kind, re: new RegExp(rule.pattern, 'i') });
    } catch {
      // invalid regex - skip the rule
    }
  }
  return out;
}

function isCompiled(rules: KindRule[] | CompiledKind[]): rules is CompiledKind[] {
  const first = rules[0];
  return first !== undefined && 're' in first && first.re instanceof RegExp;
}

/** Accepts either raw or compiled rules; compiles when needed. */
export function toCompiled(rules: KindRule[] | CompiledKind[]): CompiledKind[] {
  return isCompiled(rules) ? rules : compileKinds(rules);
}

/**
 * The string the kind rules are matched against: the visible name, the
 * technical name and the template names. The technical name is listed once
 * when it is the same as (or stands in for) the visible name.
 */
export function kindHaystack(host: Pick<Host, 'name' | 'host' | 'templates'>): string {
  const visible = host.name || host.host;
  const names = host.host && host.host !== visible ? `${visible} ${host.host}` : visible;
  return `${names} ${host.templates.join(' ')}`;
}

/**
 * First rule whose regex matches
 * "<visible name> <technical name> <template names joined by space>"
 * (case-insensitive) wins; otherwise OTHER_KIND.
 */
export function kindOf(
  host: Pick<Host, 'name' | 'host' | 'templates'>,
  rules: KindRule[] | CompiledKind[],
): string {
  const compiled = toCompiled(rules);
  const hay = kindHaystack(host);
  for (const c of compiled) {
    if (c.re.test(hay)) return c.kind;
  }
  return OTHER_KIND;
}

/** Display order: rule order (first occurrence of each kind), then OTHER_KIND. */
export function kindOrder(rules: KindRule[]): string[] {
  const order: string[] = [];
  const seen = new Set<string>([OTHER_KIND]);
  for (const rule of rules) {
    if (seen.has(rule.kind)) continue;
    seen.add(rule.kind);
    order.push(rule.kind);
  }
  order.push(OTHER_KIND);
  return order;
}
