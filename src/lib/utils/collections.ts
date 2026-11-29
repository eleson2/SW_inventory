/** Small helpers the report builders share */

/** Case-insensitive text order for report rows ("cics" next to "CICS") */
export const byText = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });

/** Append to the list under `key`, creating it (in place: no copy per item) */
export function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
	const list = map.get(key);
	if (list) list.push(value);
	else map.set(key, [value]);
}
