// plan-pinch.js
// Two-finger zoom for the floor plan and the seating plan.
//
// Both pages had the same note in them — "buttons only, no pinch — the scroll
// container already pans on touch" — and both were built the same way: a
// `.scroll` box with `overflow:auto`, holding a `.canvas` whose WIDTH is the
// zoom (EvPlanFit below sets it), re-rendered by the page when the +/- buttons move
// it. Panning was therefore free and zooming was not, which is fine on a laptop
// and wrong on the phone people actually walk the hall with.
//
// Loaded over express.static by both renderers rather than pasted into each,
// because two copies of a gesture handler drift and the second one is the one
// nobody re-tests. It is plain ES5-ish browser JS with no imports: it is a
// <script src>, not a module.
//
//   EvPlanPinch(scrollEl, canvasEl, { min, max, get, set })
//
//     get()  → the page's current zoom
//     set(z) → hand it back, which is where the page re-renders
//
//   EvPlanFit(scrollEl, canvasEl, aspect, zoom)
//
//     Zoom 1 is the WHOLE plan: as wide as the box allows and no taller than
//     the screen left below the box's top. It used to be "as wide as the box",
//     so a portrait hall on a laptop ran thousands of pixels off the bottom and
//     nobody saw the far end without scrolling the page. The box is cut to the
//     fitted plan's height, so a wide plan does not leave an empty band under it.
//
// THE RENDER IS NOT CALLED DURING THE GESTURE. Both pages rebuild their whole
// canvas — every booth, every seat — inside render(), so calling it per
// touchmove would rebuild a thousand nodes a frame. The width is written
// straight onto the element while the fingers are down and committed once on
// release, which is the same split the native FloorPlan makes between an
// Animated scale and its zoom state.
(function () {
  function spread(t) {
    var dx = t[0].clientX - t[1].clientX;
    var dy = t[0].clientY - t[1].clientY;
    return Math.sqrt(dx * dx + dy * dy) || 1;
  }
  function midpoint(t) {
    return { x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 };
  }

  window.EvPlanPinch = function (scroll, canvas, opts) {
    if (!scroll || !canvas) return;
    var o = opts || {};
    var min = o.min || 1, max = o.max || 4;
    var get = o.get || function () { return 1; };
    var set = o.set || function () {};

    var live = null;   // { d0, z0, cx, cy, sl, st, z } while two fingers are down

    scroll.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 2) return;
      var m = midpoint(e.touches);
      var box = scroll.getBoundingClientRect();
      live = {
        d0: spread(e.touches), z0: get(), z: get(), w1: canvas.offsetWidth / get(),
        // Where the fingers are over the CONTENT, so the same point can be put
        // back under them afterwards. Without this the plan slides away from
        // whatever you were trying to look at, which is the whole reason
        // someone pinched.
        cx: scroll.scrollLeft + (m.x - box.left),
        cy: scroll.scrollTop + (m.y - box.top),
        mx: m.x - box.left, my: m.y - box.top,
      };
    }, { passive: true });

    scroll.addEventListener('touchmove', function (e) {
      if (!live || e.touches.length !== 2) return;
      // Otherwise the browser pans the scroll box at the same time and the
      // plan fights the fingers.
      e.preventDefault();
      var z = live.z0 * (spread(e.touches) / live.d0);
      z = Math.max(min, Math.min(max, z));
      live.z = z;
      canvas.style.width = (live.w1 * z) + 'px';
      // Keep the pinched point under the fingers. The canvas width is the
      // fitted width times zoom, so content coordinates scale linearly with it.
      var k = z / live.z0;
      scroll.scrollLeft = live.cx * k - live.mx;
      scroll.scrollTop = live.cy * k - live.my;
    }, { passive: false });

    function end() {
      if (!live) return;
      var z = live.z;
      var was = live.z0;
      live = null;
      if (z !== was) set(z);            // the page re-renders exactly once
    }
    scroll.addEventListener('touchend', end, { passive: true });
    scroll.addEventListener('touchcancel', end, { passive: true });
  };

  var last = null;   // the plan on screen, refitted when the window changes size
  function fit(scroll, canvas, aspect, zoom) {
    if (!scroll || !canvas || !scroll.isConnected) return;
    var a = Number(aspect) || 1.5;
    var cs = getComputedStyle(scroll);
    var bx = parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
    var by = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
    var r = scroll.getBoundingClientRect();
    // Measured from the box's top in the DOCUMENT, so a page scrolled when it
    // re-renders fits the same as it did on load. Never under half the screen:
    // a plan pushed far down by a long header still gets something readable.
    var room = Math.max(window.innerHeight * 0.5, window.innerHeight - (r.top + window.pageYOffset) - 16) - by;
    var w = Math.max(0, Math.min(r.width - bx, room * a));
    scroll.style.height = (w / a + by) + 'px';
    canvas.style.width = (w * (zoom || 1)) + 'px';
    canvas.style.marginInline = 'auto';
  }
  window.EvPlanFit = function (scroll, canvas, aspect, zoom) {
    last = [scroll, canvas, aspect, zoom];
    fit(scroll, canvas, aspect, zoom);
  };
  // Not the page's render(): that rebuilds the plan, and on Android the
  // keyboard opening is a resize, which would steal focus from the seat search.
  window.addEventListener('resize', function () { if (last) fit.apply(null, last); });
})();
