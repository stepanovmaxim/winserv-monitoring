'use strict';

// Express 4 ignores the promise an async handler returns, so a failed query
// left the request hanging with no answer at all. Hand rejections to next()
// and the error middleware replies 500. Must be required before any router runs.
const Layer = require('express/lib/router/layer');

Layer.prototype.handle_request = function handleRequest(req, res, next) {
  const fn = this.handle;
  if (fn.length > 3) return next(); // error handler, not for this pass
  try {
    const r = fn(req, res, next);
    if (r && typeof r.catch === 'function') r.catch((err) => next(err || new Error('rejected')));
  } catch (err) {
    next(err);
  }
};
