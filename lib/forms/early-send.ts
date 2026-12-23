// Constraint: An early press on Save does nothing until the page works. The typed answers stay.
export const HOLD_EARLY_SENDS =
  'addEventListener("submit",function(e){var f=e.target,b=e.submitter;' +
  'if(!f.hasAttribute("action")&&!f.hasAttribute("method")&&!(b&&b.hasAttribute("formaction")))e.preventDefault()},true)';
