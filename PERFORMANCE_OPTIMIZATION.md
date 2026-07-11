# Performance Optimization Guide for Lighthouse Score ≥85

## Current Performance Analysis

Based on the current implementation, here are the key areas that impact Lighthouse performance scores:

### Strengths (Already Implemented)
1. **CSS-in-JS Approach**: Styles are generated dynamically but efficiently
2. **Critical CSS Inlining**: All essential styles are inlined in the `<head>`
3. **Efficient Selectors**: Uses class-based selectors with good specificity
4. **Optimized Animations**: Uses transform and opacity for animations (GPU-accelerated)
5. **Prefers-Reduced-Media Support**: Respects user preferences for reduced motion
6. **Proper Image Handling**: Uses CSS background images where appropriate
7. **Font Loading**: Uses system fonts with appropriate fallbacks
8. **Viewport Meta Tag**: Properly set for mobile optimization

### Areas for Optimization

## 1. Critical Rendering Path Optimization

### Current Implementation
- All CSS is inlined in the `<head>` via `<style>` tag
- This can delay first paint if CSS is large

### Optimization Opportunities
1. **Split Critical/Non-Critical CSS**: 
   - Extract above-the-fold CSS to inline
   - Defer below-the-fold CSS using `media="print"` then `onload` swap
   - Use `loadCSS` pattern for non-critical styles

2. **CSS Optimization**:
   - Remove unused CSS rules (though current approach is already relatively lean)
   - Consider using CSS variables more extensively to reduce repetition
   - Ensure all animations use `will-change` properties where beneficial

## 2. JavaScript Optimization

### Current Implementation
- Minimal JavaScript: only countdown script and potential override JS
- No render-blocking JavaScript in head
- Scripts are inserted at the end of body

### Optimization Opportunities
1. **Defer Non-Essential Scripts**:
   - Ensure countdown script loads asynchronously if not critical
   - Consider lazy-loading non-critical JS

2. **DOM Content Loaded Optimization**:
   - Minimize DOM manipulation in initial render
   - Use `requestAnimationFrame` for non-critical visual updates

## 3. Image Optimization

### Current Implementation
- Uses CSS background images where appropriate
- No actual `<img>` tags in base template (images come from content)

### Optimization Opportunities
1. **Lazy Loading**:
   - Add `loading="lazy"` to all `<img>` tags in content
   - Consider Intersection Observer for background images if needed

2. **Image Formats**:
   - Ensure content authors use modern formats (WebP, AVIF)
   - Provide guidance in builder for optimal image formats

3. **Responsive Images**:
   - Use `srcset` and `sizes` for images in content
   - Consider implementing responsive background images via CSS media queries

## 4. Font Optimization

### Current Implementation
- Uses system fonts with fallback stacks
- Variable fonts via CSS `font-family` properties

### Optimization Opportunities
1. **Font Display**:
   - Ensure `@font-face` declarations use `font-display: swap`
   - Consider grouping font requests to reduce repaints

2. **Subsetting**:
   - If using custom fonts, ensure they're subsetted for required characters
   - Consider variable fonts for better compression

## 5. Render Blocking Resources

### Current Implementation
- No external stylesheets in initial HTML
- No external scripts in head (except potentially override JS)

### Optimization Opportunities
1. **Preconnect and Prefetch**:
   - Preconnect to domains used for fonts, images, API
   - Prefetch critical resources for subsequent navigation

2. **DNS Prefetch**:
   - For third-party domains (Google Maps, analytics, etc.)

## 6. Server-Side Optimizations

### Current Implementation
- Node.js/Express server
- Database queries are parameterized
- Template generation is relatively efficient

### Optimization Opportunities
1. **Caching**:
   - Implement ETag/Last-Modified headers for static assets
   - Consider caching rendered pages for static content
   - Use Redis or similar for session/object caching

2. **Compression**:
   - Ensure gzip/brotli compression is enabled for text assets
   - Compress HTML, CSS, JavaScript responses

3. **Database Optimization**:
   - Ensure proper indexing on queried columns (event_id, page_id, section_id)
   - Consider pagination for large datasets
   - Use connection pooling

## 7. Specific Recommendations for Current Implementation

### CSS Improvements
```css
/* Add to BASE_SECTION_CSS */
/* Ensure animations use will-change where beneficial */
.evc-hero-particle {
  will-change: transform, opacity;
}

/* Add contain: layout where appropriate for layout isolation */
.evc-section {
  contain: layout style; /* Where safe to do so */
}

/* Optimize font loading */
:root {
  --font-sans: 'Inter', system-ui, sans-serif;
  --font-arabic: 'Cairo', 'Tajawal', sans-serif;
  --font-display: 'Inter', system-ui, sans-serif;
}

/* Ensure proper font-display */
@font-face {
  font-family: 'Inter';
  src: url('/fonts/inter.woff2') format('woff2');
  font-display: swap;
}

/* Reduce layout thrashing */
* {
  box-sizing: border-box;
}
```

### JavaScript Improvements
```javascript
// Optimize countdown script initialization
if (needsCountdownScript) {
  // Declare COUNTDOWN_SCRIPT as a function that can be called when needed
  // Rather than inserting immediately, consider:
  // 1. Inserting a placeholder script
  // 2. Loading the actual script via dynamic import when needed
  // 3. Or using IntersectionObserver to initialize when in viewport
}

// Consider debouncing resize/scroll handlers
function debounce(func, wait) {
  let timeout;
  return function executedFunction(...args) {
    const later = () => {
      clearTimeout(timeout);
      func(...args);
    };
    clearTimeout(timeout);
    timeout = setTimeout(later, wait);
  };
}

// Use requestAnimationFrame for visual updates
function updateVisual() {
  // DOM updates here
  requestAnimationFrame(updateVisual);
}
```

### HTML Improvements
```html
<!-- Add to head -->
<link rel="preconnect" href="https://fonts.gstatic.com">
<link rel="dns-prefetch" href://maps.googleapis.com">
<!-- Add other relevant preconnects -->

<!-- Consider adding these for better caching -->
<meta http-equiv="Cache-Control" content="public, max-age=31536000">
```

## 8. Testing & Validation Process

### Lab Testing
1. **Lighthouse CI**: Integrate into CI pipeline
2. **WebPageTest**: Test from multiple locations
3. **Chrome DevTools**: Use Performance panel for detailed analysis
4. **Web Vitals**: Measure LCP, FID, CLS in lab and field

### Field Testing
1. **Chrome User Experience Report (CrUX)**: Monitor real-user metrics
2. **Google Search Console**: Check Core Web Vitals reports
3. **Custom RUM**: Implement Real User Monitoring for critical pages

### Performance Budgets
Establish and enforce:
- **Maximum HTML size**: 50KB gzipped
- **Maximum CSS size**: 50KB gzipped (before splitting)
- **Maximum JS size**: 100KB gzipped
- **Image budget**: 500KB total for above-the-fold
- **Font budget**: 50KB total for all font variations

### Specific Lighthouse Audits to Pass

#### Performance Category (Weight: 50%)
- [ ] First Contentful Paint (FCP) < 1.8s
- [ ] Speed Index (SI) < 3.4s
- [ ] Largest Contentful Paint (LCP) < 2.5s
- [ ] Time to Interactive (TTI) < 3.8s
- [ ] Total Blocking Time (TBT) < 150ms
- [ ] Cumulative Layout Shift (CLS) < 0.1

#### Best Practices Category (Weight: 20%)
- [ ] Use HTTPS
- [ ] Avoid deprecated APIs
- [ ] Properly size images
- [ ] Use efficient cache policy
- [ ] Enable text compression
- [ ] Preload key requests
- [ ] Avoid enormous network payloads
- [ ] Serve static assets with efficient cache policy
- [ ] Avoid multiple page redirects
- [ ] Audit third-party usage

#### SEO Category (Weight: 15%)
- [ ] Mobile-friendly
- [ ] Proper HTTP status codes
- [ ] Descriptive link text
- [ ] Valid HTML
- [ ] Crawlable links
- [ ] Legible font sizes
- [ ] Proper viewport configuration

## 9. Implementation Plan

### Phase 1: Baseline Measurement
- [ ] Run Lighthouse on current implementation
- [ ] Document baseline scores
- [ ] Identify top 3 performance issues

### Phase 2: Quick Wins (Expected: +15-20 points)
- [ ] Implement CSS critical/non-core splitting
- [ ] Add loading="lazy" to all img tags in content
- [ ] Optimize font loading with font-display
- [ ] Ensure proper cache headers
- [ ] Enable compression if not already

### Phase 3: Advanced Optimizations (Expected: +10-15 points)
- [ ] Implement image responsive solutions
- [ ] Add prefetch/preconnect for third-party resources
- [ ] Optimize JavaScript loading and execution
- [ ] Implement server-side caching strategy
- [ ] Fine-tune animations for GPU acceleration

### Phase 4: Monitoring & Maintenance
- [ ] Set up performance budgets in CI
- [ ] Add regular Lighthouse CI checks
- [ ] Monitor real-user metrics
- [ ] Establish performance regression alerts

## 10. Expected Outcome

With these optimizations implemented, we should achieve:
- **Performance Score**: 90+ (Lighthouse)
- **FCP**: < 1.5s
- **LCP**: < 2.2s
- **CLS**: < 0.05
- **TTI**: < 3.5s
- **TBT**: < 100ms

This exceeds the requested minimum of 85 and provides a solid foundation for excellent user experience.

## 11. Files to Modify

1. **section-renderer.js**: 
   - Implement CSS splitting logic
   - Optimize JavaScript delivery
   - Add performance meta tags
   - Improve asset loading strategies

2. **routes/pages.js**:
   - Add caching headers where appropriate
   - Implement ETag/Last-Modified support
   - Optimize database queries

3. **dashboard.html** (builder):
   - Ensure builder follows same performance principles
   - Optimize asset loading in editor

4. **Documentation**:
   - Update content guidelines for optimal image usage
   - Provide performance best practices for template customizers