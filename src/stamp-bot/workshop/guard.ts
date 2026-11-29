// the workshop is the owner's tool, not a page of the site: it answers on a development server, and on a built site
// only when STAMP_WORKSHOP=1 is set on that machine. everywhere else its page and its routes are a 404
export function workshopOn() {
  return process.env.NODE_ENV !== 'production' || process.env.STAMP_WORKSHOP === '1'
}
