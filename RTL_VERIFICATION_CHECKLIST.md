# RTL Verification Checklist

## Core Requirements
- [ ] All layouts use logical CSS properties (margin-inline-start, padding-inline-end, etc.)
- [ ] No hardcoded left/right, left/right values in CSS
- [ ] Text-align uses `start`/`end` values instead of `left`/`right`
- [ ] Direction controlled by `[dir="rtl"]` attribute on `<html>` element
- [ ] Font-family switches to `--font-arabic` when `dir="rtl"`
- [ ] Line-height set to 1.8 on all text elements when `dir="rtl"`

## Section-by-Section Verification

### 1. Navbar ([evc-navbar])
- [ ] Logo position: left (LTR) / right (RTL)
- [ ] Navigation links: centered (both directions)
- [ ] CTA button: right (LTR) / left (RTL)
- [ ] Mobile hamburger menu: proper positioning in both directions
- [ ] Dropdown/submenu positioning: correct in RTL
- [ ] Active indicator positioning: correct in both directions

### 2. Hero ([evc-hero])
- [ ] Text alignment: start-aligned in both directions
- [ ] Event name, tagline, date pill: proper text alignment
- [ ] CTA buttons: proper order and spacing
- [ ] Countdown timer: proper layout in both directions
- [ ] Background gradient: direction-independent (should be same)
- [ ] Particle effect: position-independent (should work same)

### 3. About The Event ([evc-about-event])
- [ ] Two-column layout: text/visual order swaps correctly
- [ ] Text alignment: start-aligned in both directions
- [ ] Image positioning: correct in both directions
- [ ] Content stacking on mobile: correct order
- [ ] Blob animation positions: mirrored correctly in RTL
- [ ] Highlight blocks: proper text alignment

### 4. Stats / Social Proof ([evc-stats-social-proof])
- [ ] Stat items: proper spacing and alignment
- [ ] Number animation: works correctly in both directions
- [ ] Glow effects: position-independent
- [ ] Text alignment: start-aligned labels and values
- [ ] Container layout: proper distribution in both directions

### 5. Speakers Grid ([evc-speakers])
- [ ] Section heading: proper text alignment
- [ ] Grid layout: proper item ordering in both directions
- [ ] Card layout: image/text positioning correct
- [ ] Hover effects: symmetrical in both directions
- [ ] "View All" link: proper text alignment and positioning
- [ ] Responsive breakpoints: column count correct in both directions

### 6. Schedule / Agenda ([evc-schedule-agenda])
- [ ] Tab buttons: proper ordering and alignment
- [ ] Active tab indicator: correct positioning
- [ ] Session rows: time/speaker/track alignment
- [ ] Time column: monospace font works in both directions
- [ ] Track badge: proper positioning
- [ ] Hover effects: symmetrical
- [ ] Responsive behavior: correct in both directions

### 7. Workshops / Services ([evc-workshops-services])
- [ ] Section heading: proper text alignment
- [ ] Card layout: image/text/icon positioning correct
- [ ] Hover effects: symmetrical
- [ ] Badges: proper positioning
- [ ] CTA buttons: proper alignment
- [ ] Responsive behavior: correct column count

### 8. Sponsors / Partners ([evc-sponsors-partners])
- [ ] Section headings: proper text alignment
- [ ] Logo containers: proper spacing and alignment
- [ ] Hover effects: symmetrical scaling
- [ ] Grayscale/color transition: works correctly
- [ ] Marquee option: direction reverses correctly in RTL
- [ ] Logo ordering: proper sequence maintenance

### 9. Venue / Location ([evc-venue-location])
- [ ] Two-column layout: text/map order swaps correctly
- [ ] Venue info: proper text alignment
- [ ] Address formatting: correct in both directions
- [ ] Amenities list: proper bullet/indentation
- [ ] Map iframe: responsive and positioned correctly
- [ ] Text alignment: start-aligned for all text elements

### 10. Registration CTA ([evc-registration-cta])
- [ ] Section background: gradient direction-independent
- [ ] Headline/subtext: proper text alignment
- [ ] Button: proper positioning and sizing
- [ ] Pulse animation: position-independent
- [ ] Trust signals: proper text alignment and spacing
- [ ] Overall layout: centered and proportional

### 11. FAQ Accordion ([evc-faq-accordion])
- [ ] Section heading: proper text alignment
- [ ] Accordion items: proper spacing
- [ ] Question text: proper alignment
- [ ] Answer text: proper alignment and readability
- [ ] Chevron icon: rotates correctly in both directions (180°)
- [ ] Active item highlight: proper positioning (left/right border)
- [ ] Height animation: works correctly in both directions
- [ ] Single-open behavior: functions correctly

### 12. Footer ([evc-footer])
- [ ] Logo and text: proper alignment and spacing
- [ ] Navigation columns: proper ordering and alignment
- [ ] Column layout: correct reordering in RTL
- [ ] Social icons: proper alignment and spacing
- [ ] "Powered by evenclo": proper alignment
- [ ] Copyright text: proper alignment
- [ ] Responsive behavior: correct column stacking

## Builder Interface Verification

### Left Panel (Section Manager)
- [ ] Section list: proper ordering and dragging behavior
- [ ] Drag handle: correct positioning
- [ ] Section type icon: proper placement
- [ ] Section name: proper text alignment
- [ ] Visibility toggle: correct positioning
- [ ] Delete icon: correct positioning
- [ ] Selected section highlight: proper left/right border
- [ ] "Add Section" button: proper placement

### Canvas / Preview
- [ ] Device toolbar: proper icon placement and alignment
- [ ] Section outlines: correct positioning in both directions
- [ ] Drag handles: correct positioning and appearance
- [ ] Floating action bar: proper positioning for selected section
- [ ] LTR/RTL toggle: functional and correctly updates preview
- [ ] Responsive resizing: smooth transitions in both directions

### Right Panel (Section Settings)
- [ ] Panel title: proper text alignment
- [ ] Empty state text: proper alignment
- [ ] Section name/header: proper alignment when section selected
- [ ] Collapsible groups: proper header alignment
- [ ] Form labels: proper text alignment (start-aligned)
- [ ] Input fields: proper text alignment and positioning
- [ ] Buttons: proper alignment and spacing
- [ ] Toggle switches: proper positioning of thumb and track
- [ ] Dropdown menus: proper direction and alignment
- [ ] Color pickers: proper positioning
- [ ] Image uploaders: proper button placement and feedback
- [ ] Number steppers: proper button placement
- [ ] Real-time preview: updates correctly in both directions
- [ ] Debounce timing: consistent (300ms) in both directions

### Top Bar
- [ ] Page title: proper text alignment and editing behavior
- [ ] Device icons: proper alignment and spacing
- [ ] Undo/Redo buttons: proper ordering and positioning
- [ ] Preview button: proper placement
- [ ] Save button: proper placement and status indicators
- [ ] Publish button: proper placement and confirmation modal
- [ ] Unsaved changes indicator: proper placement
- [ ] Save timestamp: proper alignment

## Technical Implementation Checks

### CSS
- [ ] All directional properties use logical equivalents:
  - margin-left → margin-inline-start
  - margin-right → margin-inline-end
  - padding-left → padding-inline-start
  - padding-right → padding-inline-end
  - left/right positioning → inset-inline-start/end
  - text-align: left/right → text-align: start/end
  - float: left/right → inline-start/end (avoid flex/grid preferred)
  - border-left/right -> border-inline-start/end
  - border-radius properties: logical equivalents where applicable
- [ ] Font-family switches to `--font-arabic` when `dir="rtl"`
- [ ] Line-height set to 1.8 on text elements when `dir="rtl"`
- [ ] All transforms and animations are direction-independent
- [ ] No fixed pixel positioning that would break in RTL
- [ ] Flexbox and Grid layouts use `direction: rtl` correctly
- [ ] Overflow handling works correctly in both directions

### JavaScript
- [ ] No hardcoded left/right pixel calculations for positioning
- [ ] Any position calculations use logical properties or get computed styles
- [ ] Animation libraries (if any) respect direction
- [ ] Event listeners for mouse/i18n events handle both directions
- [ ] Scroll behavior works correctly in both directions
- [ ] Any DOM measurement/accounting for scrollbars works in both directions
- [ ] Popup/dropdown positioning accounts for direction
- [ ] Animation directions are correct in both LTR and RTL

### Accessibility
- [ ] All directional considerations maintain accessibility
- [ ] Reading order is logical in both directions
- [ ] Focus order follows visual order in both directions
- [ ] Screen reader announcements are correct in both languages
- [ ] Touch targets maintain proper size and spacing
- [ ] Color contrast meets requirements in both directions

## Testing Methodology
1. Set `<html dir="ltr">` and verify LTR layout
2. Set `<html dir="rtl">` and verify RTL layout
3. Toggle direction dynamically and verify smooth transition
4. Test at all responsive breakpoints in both directions
5. Test with actual Arabic content (not just mirrored Latin)
6. Test with mixed content (numbers, LTR phrases in RTL context)
7. Verify keyboard navigation works in both directions
8. Verify screen reader output makes sense in both directions
9. Test edge cases: long words, mixed-direction content
10. Validate no horizontal overflow in either direction

## Known Issues to Watch For
- [ ] Hardcoded pixel values for positioning
- [ ] Fixed positioning that doesn't account for scrollbar width differences
- [ ] Text alignment that doesn't switch properly
- [ ] Icon rotations that need adjustment (some icons may need different angles)
- [ ] Animation origins/transform origins that need adjustment
- [ ] Flex item ordering that needs explicit reversal
- [ ] Grid item placement that needs adjustment
- [ ] Margin collapsing differences between LTR/RTL
- [ ] Paint order differences affecting shadows/z-index