import { supabase, supabaseUrl, supabaseAnonKey } from './supabase'

export async function deleteAccountAndData(): Promise<void> {
  const { data } = await supabase.auth.getSession()
  const session = data.session
  if (!session) throw new Error('Not signed in')

  const res = await fetch(`${supabaseUrl}/auth/v1/user`, {
    method: 'DELETE',
    headers: {
      apikey: supabaseAnonKey,
      Authorization: `Bearer ${session.access_token}`,
      'Content-Type': 'application/json',
    },
  })

  if (!res.ok) throw new Error('Account deletion was not confirmed')
  await supabase.auth.signOut({ scope: 'local' })
}
