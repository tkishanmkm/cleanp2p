export async function saveAddressAndVerifyDidit(payload: any) {
  try {
    const res = await fetch('/api/kyc/initiate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })

    const contentType = res.headers.get('content-type')

    // Safely parse non-JSON server responses
    if (!res.ok || !contentType?.includes('application/json')) {
      // Do not print a provider/server HTML body; it can contain request context.
      throw new Error(`Server error (${res.status}). Check server logs.`)
    }

    const data = await res.json()
    return data
  } catch (err: any) {
    console.warn('Verification request failed; inspect the server-side request identifier.')
    throw err
  }
}
