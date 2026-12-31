// These are the only account fields sent to the browser. The reader list is admin-only.
export type Viewer = {
  role: 'admin' | 'reader' | 'viewer'
  email?: string
}
