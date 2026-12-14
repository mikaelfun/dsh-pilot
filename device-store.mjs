// DSH credential-record adapter. Pass the host's exported credentialKey helper.
// This scope belongs only to the mobile Host Bundle; no browser-auth records are used.
const scope = 'dsh-mobile-bridge'
const prefix = `${scope}/device-`
const deviceIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u

export function createDeviceStore(credentials, credentialKey, now = Date.now) {
  const keyOf = id => {
    if (typeof id !== 'string' || !deviceIdPattern.test(id)) throw new TypeError('invalid device id')
    // Native CredentialKey segments must start with a letter; UUIDs may start with a digit.
    return credentialKey(scope, `device-${id}`)
  }
  return {
    async read(id) {
      const record = await credentials.readRecord(keyOf(id))
      return record?.kind === 'grant' ? record.payload : undefined
    },
    async create(id, record) {
      await credentials.modifyRecord(keyOf(id), current => {
        if (current !== undefined) throw new Error('device record already exists')
        return { kind: 'grant', payload: { label: record.label, hash: record.hash, createdAt: now() } }
      })
    },
    async remove(id) {
      await credentials.deleteRecord(keyOf(id))
    },
    /** Paired devices without secrets, newest first. */
    async list() {
      const out = []
      for (const { key } of await credentials.listRecords()) {
        const id = String(key).startsWith(prefix) ? String(key).slice(prefix.length) : ''
        if (!deviceIdPattern.test(id)) continue
        const payload = await this.read(id)
        if (payload) out.push({ id, label: String(payload.label ?? ''), createdAt: Number(payload.createdAt ?? 0) })
      }
      return out.sort((a, b) => b.createdAt - a.createdAt)
    },
  }
}
