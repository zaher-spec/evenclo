import { showsPoweredBy } from './lib/client-hosts.js';
// Enhanced landing page template for conferences and B2B events
// Features: modern design, animations, photo/video support, seamless transitions, responsive layout

const DEFAULT_HTML = `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>{{EVENT_TITLE}}</title>
</head>
<body>
    <!-- Hero Section with Background Video/Image -->
    <section class="hero" id="hero">
        <div class="hero-overlay"></div>
        <div class="hero-content">
            <div class="hero-badge">Registration Open</div>
            <h1 class="hero-title">{{EVENT_TITLE}}</h1>
            <p class="hero-tagline">{{EVENT_TAGLINE}}</p>
            <div class="hero-details">
                <div class="detail-item">
                    <span class="detail-icon">📅</span>
                    <span class="detail-text">{{EVENT_DATE}} {{EVENT_TIME}}</span>
                </div>
                <div class="detail-item">
                    <span class="detail-icon">📍</span>
                    <span class="detail-text">{{EVENT_LOCATION}}</span>
                </div>
            </div>
            <button class="hero-cta" id="register-btn">Register Now</button>
        </div>
    </section>

    <!-- Event Highlights Section -->
    <section class="highlights" id="highlights">
        <div class="container">
            <h2 class="section-title">Event Highlights</h2>
            <div class="highlights-grid">
                {{#EVENT_HIGHLIGHTS}}
                <div class="highlight-card">
                    <div class="highlight-icon">{{ICON}}</div>
                    <h3 class="highlight-title">{{TITLE}}</h3>
                    <p class="highlight-description">{{DESCRIPTION}}</p>
                </div>
                {{/EVENT_HIGHLIGHTS}}
            </div>
        </div>
    </section>

    <!-- Agenda Section -->
    <section class="agenda" id="agenda">
        <div class="container">
            <h2 class="section-title">Agenda & Sessions</h2>
            <div class="agenda-tabs">
                {{#EVENT_DAYS}}
                <button class="agenda-tab{{#if @first}} active{{/if}}" data-day="{{DAY_INDEX}}">Day {{DAY_INDEX}}</button>
                {{/EVENT_DAYS}}
            </div>
            <div class="agenda-content">
                {{#EVENT_DAYS}}
                <div class="agenda-day{{#if @first}} active{{/if}}" data-day="{{DAY_INDEX}}">
                    <div class="agenda-time">{{TIME}}</div>
                    <h3 class="agenda-session-title">{{SESSION_TITLE}}</h3>
                    <p class="agenda-session-description">{{SESSION_DESCRIPTION}}</p>
                    <p class="agenda-speaker"><strong>Speaker:</strong> {{SPEAKER_NAME}}</p>
                    {{#if SPEAKER_BIO}}
                    <p class="agenda-speaker-bio">{{SPEAKER_BIO}}</p>
                    {{/if}}
                </div>
                {{/EVENT_DAYS}}
            </div>
        </div>
    </section>

    <!-- Speakers Section -->
    <section class="speakers" id="speakers">
        <div class="container">
            <h2 class="section-title">Featured Speakers</h2>
            <div class="speakers-grid">
                {{#EVENT_SPEAKERS}}
                <div class="speaker-card">
                    <div class="speaker-image" style="background-image: url('{{IMAGE_URL}}');"></div>
                    <h3 class="speaker-name">{{NAME}}</h3>
                    <p class="speaker-title">{{TITLE}}</p>
                    <p class="speaker-company">{{COMPANY}}</p>
                    <div class="speaker-social">
                        {{#SOCIAL_LINKS}}
                        <a href="{{URL}}" target="_blank" class="social-link">{{ICON}}</a>
                        {{/SOCIAL_LINKS}}
                    </div>
                </div>
                {{/EVENT_SPEAKERS}}
            </div>
        </div>
    </section>

    <!-- Sponsors Section -->
    <section class="sponsors" id="sponsors">
        <div class="container">
            <h2 class="section-title">Our Sponsors</h2>
            <div class="sponsors-logos">
                {{#EVENT_SPONSORS}}
                <div class="sponsor-logo">
                    <img src="{{LOGO_URL}}" alt="{{NAME}}">
                </div>
                {{/EVENT_SPONSORS}}
            </div>
        </div>
    </section>

    <!-- Location/Map Section -->
    <section class="location" id="location">
        <div class="container">
            <h2 class="section-title">Event Location</h2>
            <div class="map-container">
                {{EVENT_MAP_IFRAME}}
            </div>
            <div class="location-details">
                <h3>{{EVENT_VENUE_NAME}}</h3>
                <p class="location-address">{{EVENT_ADDRESS}}</p>
                <p class="location-details-text">{{EVENT_LOCATION_DETAILS}}</p>
            </div>
        </div>
    </section>

    <!-- Registration Form Section -->
    <section class="registration" id="registration">
        <div class="container">
            <h2 class="section-title">Register Now</h2>
            <p class="registration-subtitle">Join hundreds of professionals at this premier event</p>
            <form id="reg-form" class="registration-form">
                <div class="form-row">
                    <div class="form-group">
                        <label for="full_name">Full Name</label>
                        <input type="text" id="full_name" name="full_name" required>
                    </div>
                    <div class="form-group">
                        <label for="email">Email Address</label>
                        <input type="email" id="email" name="email" required>
                    </div>
                </div>
                <div class="form-row">
                    <div class="form-group">
                        <label for="company">Company/Organization</label>
                        <input type="text" id="company" name="company">
                    </div>
                    <div class="form-group">
                        <label for="title">Job Title</label>
                        <input type="text" id="title" name="title">
                    </div>
                </div>
                <div id="dynamic-fields"></div>
                <button type="submit" id="submit-btn" class="registration-cta">Complete Registration</button>
                <p id="form-error" class="form-error"></p>
            </form>
            <div id="success" class="registration-success">
                <h3>Registration Successful!</h>
                <p>Thank you for registering. Check your email for confirmation and event details.</p>
            </div>
        </div>
    </section>

    <!-- Footer -->
    <footer class="footer">
        <div class="container">
            <div class="footer-content">
                <div class="footer-logo">Powered by evenclo.</div>
                <div class="footer-links">
                    <a href="#">Privacy Policy</a>
                    <a href="#">Terms of Service</a>
                    <a href="#">Contact Us</a>
                </div>
            </div>
        </div>
    </footer>
</body>
</html>
`;

const DEFAULT_CSS = `
/* CSS Variables for Theme */
:root {
    --primary-color: #3a2451;
    --accent-color: #ffa345;
    --background-color: #ffffff;
    --text-color: #333333;
    --light-text: #666666;
    --border-color: #eeeeee;
    --shadow-color: rgba(0, 0, 0, 0.1);
    --hover-shadow: rgba(0, 0, 0, 0.15);
}

/* Base Styles */
* {
    margin: 0;
    padding: 0;
    box-sizing: border-box;
}

body {
    font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
    line-height: 1.6;
    color: var(--text-color);
    background-color: var(--background-color);
    overflow-x: hidden;
}

/* Container */
.container {
    width: 90%;
    max-width: 1200px;
    margin: 0 auto;
    padding: 0 15px;
}

/* Section Styles */
section {
    padding: 80px 0;
}

.section-title {
    text-align: center;
    font-size: 2.5rem;
    margin-bottom: 50px;
    position: relative;
    color: var(--primary-color);
}

.section-title::after {
    content: '';
    display: block;
    width: 80px;
    height: 4px;
    background: var(--accent-color);
    margin: 20px auto 0;
    border-radius: 2px;
}

/* Hero Section */
.hero {
    position: relative;
    height: 100vh;
    min-height: 600px;
    background: linear-gradient(135deg, #1a0d1e 0%, #3a2451 70%, #4a2f62 100%);
    overflow: hidden;
}

.hero-overlay {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background: rgba(0, 0, 0, 0.5);
}

.hero-content {
    position: relative;
    z-index: 2;
    text-align: center;
    color: white;
    padding: 0 20px;
    height: 100%;
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
}

.hero-badge {
    display: inline-block;
    background: var(--accent-color);
    color: var(--primary-color);
    font-size: 0.9rem;
    font-weight: 700;
    padding: 8px 16px;
    border-radius: 20px;
    text-transform: uppercase;
    letter-spacing: 1px;
    margin-bottom: 20px;
    animation: pulse 2s infinite;
}

.hero-title {
    font-size: 3.5rem;
    margin-bottom: 15px;
    font-weight: 800;
    text-shadow: 0 2px 4px rgba(0,0,0,0.3);
}

.hero-tagline {
    font-size: 1.5rem;
    margin-bottom: 30px;
    opacity: 0.9;
    font-style: italic;
}

.hero-details {
    display: flex;
    justify-content: center;
    gap: 40px;
    flex-wrap: wrap;
    margin-bottom: 40px;
}

.detail-item {
    display: flex;
    align-items: center;
    gap: 8px;
    background: rgba(255, 255, 255, 0.1);
    padding: 12px 20px;
    border-radius: 50px;
}

.detail-icon {
    font-size: 1.2rem;
}

.detail-text {
    font-size: 1.1rem;
}

.hero-cta {
    background: var(--accent-color);
    color: var(--primary-color);
    border: none;
    padding: 15px 40px;
    font-size: 1.2rem;
    font-weight: 700;
    border-radius: 50px;
    cursor: pointer;
    transition: all 0.3s ease;
    box-shadow: 0 4px 15px rgba(255, 163, 69, 0.4);
    text-transform: uppercase;
    letter-spacing: 1px;
}

.hero-cta:hover {
    transform: translateY(-3px);
    box-shadow: 0 6px 20px rgba(255, 163, 69, 0.6);
}

/* Highlights Section */
.highlights {
    background-color: #f8f9ff;
}

.highlights-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
    gap: 30px;
    margin-top: 40px;
}

.highlight-card {
    background: white;
    border-radius: 16px;
    padding: 30px;
    text-align: center;
    box-shadow: 0 4px 12px var(--shadow-color);
    transition: transform 0.3s ease, box-shadow 0.3s ease;
}

.highlight-card:hover {
    transform: translateY(-10px);
    box-shadow: 0 8px 20px var(--hover-shadow);
}

.highlight-icon {
    font-size: 3rem;
    margin-bottom: 20px;
    color: var(--accent-color);
}

.highlight-title {
    font-size: 1.4rem;
    margin-bottom: 15px;
    color: var(--primary-color);
}

.highlight-description {
    color: var(--light-text);
    line-height: 1.6;
}

/* Agenda Section */
.agenda {
    background-color: #fff;
}

.agenda-tabs {
    display: flex;
    justify-center: center;
    gap: 15px;
    margin-bottom: 40px;
    flex-wrap: wrap;
}

.agenda-tab {
    background: transparent;
    border: 2px solid var(--border-color);
    color: var(--text-color);
    padding: 12px 24px;
    border-radius: 50px;
    cursor: pointer;
    font-weight: 600;
    transition: all 0.3s ease;
}

.agenda-tab:hover, .agenda-tab.active {
    background: var(--primary-color);
    color: white;
    border-color: var(--primary-color);
}

.agenda-content {
    display: none;
}

.agenda-content.active {
    display: block;
    animation: fadeIn 0.5s ease;
}

.agenda-day {
    background: #f8f9ff;
    border-radius: 16px;
    padding: 30px;
    margin-bottom: 30px;
}

.agenda-time {
    display: inline-block;
    background: var(--accent-color);
    color: white;
    padding: 4px 12px;
    border-radius: 20px;
    font-size: 0.9rem;
    font-weight: 600;
    margin-bottom: 15px;
}

.agenda-session-title {
    font-size: 1.6rem;
    margin-bottom: 12px;
    color: var(--primary-color);
}

.agenda-session-description {
    color: var(--light-text);
    margin-bottom: 15px;
    line-height: 1.6;
}

.agenda-speaker {
    font-weight: 600;
    color: var(--text-color);
    margin-bottom: 8px;
}

.agenda-speaker-bio {
    font-size: 0.9rem;
    color: var(--light-text);
    line-height: 1.6;
}

/* Speakers Section */
.speakers {
    background-color: #f8f9ff;
}

.speakers-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
    gap: 25px;
    margin-top: 40px;
}

.speaker-card {
    background: white;
    border-radius: 16px;
    overflow: hidden;
    box-shadow: 0 4px 12px var(--shadow-color);
    transition: transform 0.3s ease, box-shadow 0.3s ease;
}

.speaker-card:hover {
    transform: translateY(-8px);
    box-shadow: 0 8px 20px var(--hover-shadow);
}

.speaker-image {
    width: 100%;
    height: 200px;
    background-size: cover;
    background-position: center;
    background-repeat: no-repeat;
}

.speaker-name {
    font-size: 1.4rem;
    margin: 20px 15px 8px;
    color: var(--primary-color);
}

.speaker-title {
    font-size: 1.1rem;
    color: var(--light-text);
    margin: 0 15px 8px;
}

.speaker-company {
    font-size: 0.9rem;
    color: #888;
    margin: 0 15px 12px;
}

.speaker-social {
    display: flex;
    justify-content: center;
    gap: 12px;
    margin: 0 15px 20px;
}

.social-link {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    background: var(--border-color);
    border-radius: 50%;
    color: var(--text-color);
    font-size: 1.2rem;
    transition: all 0.3s ease;
}

.social-link:hover {
    background: var(--accent-color);
    color: white;
    transform: rotate(360deg);
}

/* Sponsors Section */
.sponsors {
    background-color: white;
}

.sponsors-logos {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 30px;
    margin-top: 40px;
}

.sponsor-logo {
    flex: 0 0 180px;
    height: 80px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: white;
    border-radius: 12px;
    box-shadow: 0 2px 8px var(--shadow-color);
    transition: transform 0.3s ease;
}

.sponsor-logo:hover {
    transform: translateY(-5px);
}

.sponsor-logo img {
    max-height: 50px;
    max-width: 100%;
    object-fit: contain;
    filter: grayscale(100%);
    opacity: 0.7;
    transition: all 0.3s ease;
}

.sponsor-logo img:hover {
    filter: grayscale(0%);
    opacity: 1;
}

/* Location Section */
.location {
    background-color: #f8f9ff;
}

.map-container {
    border-radius: 16px;
    overflow: hidden;
    box-shadow: 0 4px 12px var(--shadow-color);
    height: 400px;
    margin-bottom: 40px;
}

.location-details {
    text-align: center;
}

.location-details h3 {
    font-size: 1.8rem;
    margin-bottom: 15px;
    color: var(--primary-color);
}

.location-address {
    font-size: 1.2rem;
    color: var(--light-text);
    margin-bottom: 20px;
}

.location-details-text {
    color: #666;
    line-height: 1.8;
    max-width: 600px;
    margin: 0 auto;
}

/* Registration Section */
.registration {
    background: linear-gradient(135deg, #fff0f5 0%, #ffe6f0 100%);
}

.registration-form {
    background: white;
    border-radius: 20px;
    padding: 40px;
    box-shadow: 0 8px 25px var(--shadow-color);
}

.form-row {
    display: flex;
    gap: 20px;
    margin-bottom: 25px;
}

.form-group {
    flex: 1;
}

.form-group label {
    display: block;
    margin-bottom: 8px;
    font-weight: 600;
    color: var(--primary-color);
    font-size: 1rem;
}

.form-group input,
.form-group select,
.form-group textarea {
    width: 100%;
    padding: 14px 16px;
    border: 2px solid var(--border-color);
    border-radius: 10px;
    font-size: 1rem;
    transition: border-color 0.3s ease;
}

.form-group input:focus,
.form-group select:focus,
.form-group textarea:focus {
    outline: none;
    border-color: var(--accent-color);
    box-shadow: 0 0 0 3px rgba(255, 163, 69, 0.2);
}

.form-group input::placeholder {
    color: #bbb;
}

.registration-cta {
    background: var(--primary-color);
    color: white;
    border: none;
    padding: 16px 40px;
    font-size: 1.2rem;
    font-weight: 700;
    border-radius: 50px;
    cursor: pointer;
    width: 100%;
    transition: all 0.3s ease;
    box-shadow: 0 4px 15px rgba(58, 36, 81, 0.4);
    text-transform: uppercase;
    letter-spacing: 1px;
}

.registration-cta:hover {
    transform: translateY(-3px);
    box-shadow: 0 6px 20px rgba(58, 36, 81, 0.6);
}

.form-error {
    color: #e74c3c;
    font-size: 0.9rem;
    margin-top: 10px;
    display: none;
    min-height: 20px;
}

.registration-success {
    text-align: center;
    padding: 40px;
    display: none;
    animation: fadeIn 0.5s ease;
}

.registration-success h3 {
    color: var(--primary-color);
    margin-bottom: 15px;
}

.registration-success p {
    color: var(--light-text);
    line-height: 1.6;
}

/* Footer */
.footer {
    background-color: var(--primary-color);
    color: white;
    padding: 40px 0 20px;
}

.footer-content {
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 20px;
}

.footer-logo {
    font-size: 1.2rem;
    font-weight: 600;
}

.footer-links a {
    color: rgba(255, 255, 255, 0.8);
    text-decoration: none;
    margin: 0 12px;
    font-size: 0.9rem;
    transition: color 0.3s ease;
}

.footer-links a:hover {
    color: white;
}

/* Animations */
@keyframes pulse {
    0% { transform: scale(1); }
    50% { transform: scale(1.05); }
    100% { transform: scale(1); }
}

@keyframes fadeIn {
    from { opacity: 0; transform: translateY(20px); }
    to { opacity: 1; transform: translateY(0); }
}

@keyframes slideUp {
    from { opacity: 0; transform: translateY(30px); }
    to { opacity: 1; transform: translateY(0); }
}

/* Responsive Design */
@media (max-width: 768px) {
    .hero-title {
        font-size: 2.5rem;
    }

    .hero-tagline {
        font-size: 1.2rem;
    }

    .section-title {
        font-size: 2rem;
    }

    .hero-details {
        flex-direction: column;
        gap: 15px;
    }

    .form-row {
        flex-direction: column;
    }

    .agenda-tabs {
        flex-wrap: wrap;
    }

    .speakers-grid,
    .highlights-grid {
        grid-template-columns: 1fr;
    }

    .sponsors-logos {
        justify-content: center;
    }

    .sponsor-logo {
        flex: 0 0 150px;
    }

    .map-container {
        height: 300px;
    }
}

@media (max-width: 480px) {
    .hero-title {
        font-size: 2rem;
    }

    .hero-tagline {
        font-size: 1rem;
    }

    .section-title {
        font-size: 1.6rem;
    }

    .hero-badge {
        font-size: 0.8rem;
        padding: 6px 12px;
    }

    .hero-cta,
    .registration-cta {
        padding: 12px 24px;
        font-size: 1rem;
    }

    .form-row {
        gap: 10px;
    }

    .footer-content {
        flex-direction: column;
        text-align: center;
    }

    .footer-links {
        margin-top: 15px;
    }
}

/* Utility Classes */
.hidden {
    display: none !important;
}

.fade-in {
    animation: fadeIn 0.5s ease forwards;
}

.slide-up {
    animation: slideUp 0.5s ease forwards;
}
`;

const DEFAULT_JS = `
/* Enhanced Landing Page JavaScript */
/* Handles animations, form validation, tab switching, and dynamic content */

document.addEventListener('DOMContentLoaded', function() {
    // Initialize all components
    initHeroAnimations();
    initAgendaTabs();
    initFormValidation();
    initScrollAnimations();
    loadDynamicFields();

    // Add entrance animations to elements
    animateOnScroll();
});

/* Hero Section Animations */
function initHeroAnimations() {
    const heroContent = document.querySelector('.hero-content');
    const heroBadge = document.querySelector('.hero-badge');
    const heroTitle = document.querySelector('.hero-title');
    const heroTagline = document.querySelector('.hero-tagline');
    const heroDetails = document.querySelector('.hero-details');
    const heroCta = document.querySelector('.hero-cta');

    if (heroContent) {
        // Staggered entrance animation
        setTimeout(() => {
            heroBadge.classList.add('fade-in');
        }, 100);

        setTimeout(() => {
            heroTitle.classList.add('fade-in');
        }, 300);

        setTimeout(() => {
            heroTagline.classList.add('fade-in');
        }, 500);

        setTimeout(() => {
            heroDetails.classList.add('fade-in');
        }, 700);

        setTimeout(() => {
            heroCta.classList.add('fade-in');
        }, 900);
    }
}

/* Agenda Tab Switching */
function initAgendaTabs() {
    const tabs = document.querySelectorAll('.agenda-tab');
    const contents = document.querySelectorAll('.agenda-day');

    tabs.forEach(tab => {
        tab.addEventListener('click', function() {
            // Remove active class from all tabs
            tabs.forEach(t => t.classList.remove('active'));
            // Add active class to clicked tab
            this.classList.add('active');

            // Hide all agenda day contents
            contents.forEach(content => {
                content.classList.remove('active');
                content.classList.remove('fade-in');
            });

            // Show selected agenda day
            const dayIndex = this.getAttribute('data-day');
            const selectedContent = document.querySelector('.agenda-day[data-day="' + dayIndex + '"]');
            if (selectedContent) {
                selectedContent.classList.add('active');
                // Trigger animation after a slight delay
                setTimeout(() => {
                    selectedContent.classList.add('fade-in');
                }, 50);
            }
        });
    });
}

/* Form Validation and Submission */
function initFormValidation() {
    const form = document.getElementById('reg-form');
    const submitBtn = document.getElementById('submit-btn');
    const errorEl = document.getElementById('form-error');
    const successEl = document.getElementById('success');

    if (form) {
        form.addEventListener('submit', async function(e) {
            e.preventDefault();

            // Clear previous errors
            errorEl.style.display = 'none';
            errorEl.textContent = '';

            // Get form values
            const full_name = document.getElementById('full_name').value.trim();
            const email = document.getElementById('email').value.trim();
            const company = document.getElementById('company') ? document.getElementById('company').value.trim() : '';
            const title = document.getElementById('title') ? document.getElementById('title').value.trim() : '';

            // Basic validation
            if (!full_name || !email) {
                errorEl.textContent = 'Please fill in all required fields.';
                errorEl.style.display = 'block';
                return;
            }

            // Email validation
            const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
            if (!emailRegex.test(email)) {
                errorEl.textContent = 'Please enter a valid email address.';
                errorEl.style.display = 'block';
                return;
            }

            // Collect dynamic field responses
            const responses = [];
            document.querySelectorAll('#dynamic-fields .field').forEach(wrap => {
                const fieldId = wrap.dataset.fieldId;
                const input = wrap.querySelector('input, select, textarea');
                if (!input) return;

                let value = '';
                if (input.type === 'checkbox') {
                    value = input.checked ? 'true' : '';
                } else if (input.type === 'radio') {
                    if (input.checked) value = input.value;
                } else {
                    value = input.value.trim();
                }

                if (value !== '' || input.required) {
                    responses.push({ field_id: fieldId, value });
                }
            });

            // Prepare registration data
            const registrationData = {
                full_name,
                email,
                company,
                title,
                responses
            };

            // Disable button and show loading state
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<span>Registering...</span><span class="loading-spinner"></span>';

            try {
                const response = await fetch('/api/registrants', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(registrationData)
                });

                const data = await response.json();

                if (!response.ok) {
                    throw new Error(data.error || 'Registration failed');
                }

                // Hide form, show success message
                form.style.display = 'none';
                successEl.style.display = 'block';
                successEl.classList.add('fade-in');

                // Reset form for potential reuse
                form.reset();

            } catch (err) {
                errorEl.textContent = err.message || 'Registration failed. Please try again.';
                errorEl.style.display = 'block';
                submitBtn.disabled = false;
                submitBtn.innerHTML = 'Complete Registration';
            }
        });
    }
}

/* Load Dynamic Fields from API */
function loadDynamicFields() {
    fetch('/api/fields')
        .then(response => response.json())
        .then(fields => {
            const container = document.getElementById('dynamic-fields');
            if (!container) return;

            fields.forEach(field => {
                const wrap = document.createElement('div');
                wrap.className = 'field';
                wrap.dataset.fieldId = field.id;

                let inputHtml = '';
                switch (field.field_type) {
                    case 'text':
                        inputHtml = \`<label>\${escapeHtml(field.label)}</label><input type="text" \${field.required ? 'required' : ''} placeholder="">\`;
                        break;
                    case 'textarea':
                        inputHtml = \`<label>\${escapeHtml(field.label)}</label><textarea \${field.required ? 'required' : ''} rows="4" placeholder=""></textarea>\`;
                        break;
                    case 'select': {
                        const options = (field.options || []).map(o => \`<option value="\${escapeHtml(o)}">\${escapeHtml(o)}</option>\`).join('');
                        inputHtml = \`<label>\${escapeHtml(field.label)}</label><select \${field.required ? 'required' : ''}><option value="">Select...</option>\${options}</select>\`;
                        break;
                    }
                    case 'checkbox':
                        inputHtml = \`<label><input type="checkbox" \${field.required ? 'required' : ''}> \${escapeHtml(field.label)}</label>\`;
                        break;
                    case 'radio': {
                        const options = (field.options || []).map(o => \`<label><input type="radio" name="field_\${field.id}" \${field.required ? 'required' : ''} value="\${escapeHtml(o)}"> \${escapeHtml(o)}</label>\`).join('');
                        inputHtml = \`<label>\${escapeHtml(field.label)}</label><div class="radio-group">\${options}</div>\`;
                        break;
                    }
                    case 'date':
                        inputHtml = \`<label>\${escapeHtml(field.label)}</label><input type="date" \${field.required ? 'required' : ''}>\`;
                        break;
                    default:
                        inputHtml = \`<label>\${escapeHtml(field.label)}</label><input type="text" \${field.required ? 'required' : ''} placeholder="">\`;
                }

                wrap.innerHTML = inputHtml;
                container.appendChild(wrap);
            });
        })
        .catch(err => {
            console.error('Could not load registration fields', err);
            const container = document.getElementById('dynamic-fields');
            if (container) {
                container.innerHTML = '<p class="form-error">Unable to load additional fields at this time.</p>';
            }
        });
}

/* Scroll Animations */
function initScrollAnimations() {
    const elements = document.querySelectorAll('.highlight-card, .speaker-card, .sponsor-logo, .agenda-day');

    const observer = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                entry.target.classList.add('slide-up');
                observer.unobserve(entry.target); // Only animate once
            }
        });
    }, {
        threshold: 0.1,
        rootMargin: '0px 0px -50px 0px'
    });

    elements.forEach(element => {
        observer.observe(element);
    });
}

function animateOnScroll() {
    // Initial check for elements already in viewport
    const elements = document.querySelectorAll('.highlight-card, .speaker-card, .sponsor-logo, .agenda-day');
    elements.forEach(element => {
        if (isInViewport(element)) {
            element.classList.add('slide-up');
        }
    });
}

function isInViewport(element) {
    const rect = element.getBoundingClientRect();
    return (
        rect.top >= 0 &&
        rect.left >= 0 &&
        rect.bottom <= (window.innerHeight || document.documentElement.clientHeight) &&
        rect.right <= (window.innerWidth || document.documentElement.clientWidth)
    );
}

/* Utility Functions */
function escapeHtml(str) {
    if (str == null) return '';
    return String(str).replace(/[&<>"']/g, (c) => ({
        '&': '&', '<': '<', '>': '>', '"': '"', "'": '''
    }[c]));
}

/* Handle parallax effect for hero section */
window.addEventListener('scroll', function() {
    const hero = document.querySelector('.hero');
    if (hero) {
        const scrollPosition = window.pageYOffset;
        hero.style.backgroundPositionY = scrollPosition * 0.5 + 'px';
    }
});

/* Smooth scrolling for anchor links */
document.querySelectorAll('a[href^="#"]').forEach(anchor => {
    anchor.addEventListener('click', function(e) {
        const href = this.getAttribute('href');
        if (href !== '#') {
            e.preventDefault();
            const targetElement = document.querySelector(href);
            if (targetElement) {
                window.scrollTo({
                    top: targetElement.offsetTop - 80,
                    behavior: 'smooth'
                });
            }
        }
    });
});
`;

/**
 * Returns the default landing page configuration for new events
 */
export function defaultLandingPage() {
    return {
        mode: 'advanced',
        html: DEFAULT_HTML,
        css: DEFAULT_CSS,
        js: DEFAULT_JS,
        unlayer_design: null,
    };
}

/**
 * Wraps the stored html/css/js into a complete HTML document, substituting
 * merge tags with real event data. Used both for the live public page and
 * for the editor's preview pane, so what you see in preview is exactly
 * what visitors see.
 */
export function renderLandingPage(landingPage, event) {
    // Process venue information
    const venue = [event.venue_name, event.venue_city].filter(Boolean).join(', ') || 'Details coming soon';

    // Process date and time
    const eventDate = event.starts_at ? new Date(event.starts_at).toLocaleDateString('en-US', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
    }) : 'Date TBA';

    const eventTime = event.starts_at ? new Date(event.starts_at).toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit'
    }) : 'Time TBA';

    // Process event tagline (use description or generate one)
    const eventTagline = event.description || 'Join us for an unforgettable experience';

    // Process location for Google Maps
    const eventLocation = venue;
    const eventMapIframe = event.venue_name && event.venue_city ?
        `<iframe
            src="https://www.google.com/maps/embed/v1/place?key=YOUR_GOOGLE_MAPS_API_KEY&q=${encodeURIComponent(venue)}"
            width="100%"
            height="400"
            style="border:0;"
            allowfullscreen=""
            loading="lazy">
        </iframe>` :
        '<div class="map-placeholder">Location details coming soon</div>';

    // Process highlights data
    const highlightsHtml = landingPage && landingPage.unlayer_design ? landingPage.unlayer_design :
        `{{#EVENT_HIGHLIGHTS}}
        <div class="highlight-card">
            <div class="highlight-icon">{{ICON}}</div>
            <h3 class="highlight-title">{{TITLE}}</h3>
            <p class="highlight-description">{{DESCRIPTION}}</p>
        </div>
        {{/EVENT_HIGHLIGHTS}}`;

    // Process speakers data
    const speakersHtml = landingPage && landingPage.unlayer_design ? landingPage.unlayer_design :
        `{{#EVENT_SPEAKERS}}
        <div class="speaker-card">
            <div class="speaker-image" style="background-image: url('{{IMAGE_URL}}');"></div>
            <h3 class="speaker-name">{{NAME}}</h3>
            <p class="speaker-title">{{TITLE}}</p>
            <p class="speaker-company">{{COMPANY}}</p>
            <div class="speaker-social">
                {{#SOCIAL_LINKS}}
                <a href="{{URL}}" target="_blank" class="social-link">{{ICON}}</a>
                {{/SOCIAL_LINKS}}
            </div>
        </div>
        {{/EVENT_SPEAKERS}}`;

    // Process sponsors data
    const sponsorsHtml = landingPage && landingPage.unlayer_design ? landingPage.unlayer_design :
        `{{#EVENT_SPONSORS}}
        <div class="sponsor-logo">
            <img src="{{LOGO_URL}}" alt="{{NAME}}">
        </div>
        {{/EVENT_SPONSORS}}`;

    // Process days data for agenda
    const daysHtml = landingPage && landingPage.unlayer_design ? landingPage.unlayer_design :
        `{{#EVENT_DAYS}}
        <div class="agenda-day{{#if @first}} active{{/if}}" data-day="{{DAY_INDEX}}">
            <div class="agenda-time">{{TIME}}</div>
            <h3 class="agenda-session-title">{{SESSION_TITLE}}</h3>
            <p class="agenda-session-description">{{SESSION_DESCRIPTION}}</p>
            <p class="agenda-speaker"><strong>Speaker:</strong> {{SPEAKER_NAME}}</p>
            {{#if SPEAKER_BIO}}
            <p class="agenda-speaker-bio">{{SPEAKER_BIO}}</p>
            {{/if}}
        </div>
        {{/EVENT_DAYS}}`;

    // Process tabs for agenda
    const tabsHtml = landingPage && landingPage.unlayer_design ? landingPage.unlayer_design :
        `{{#EVENT_DAYS}}
        <button class="agenda-tab{{#if @first}} active{{/if}}" data-day="{{DAY_INDEX}}">Day {{DAY_INDEX}}</button>
        {{/EVENT_DAYS}}`;

    // Process registration form - use the default form from our template
    const registrationFormHtml = `
        <h2 class="section-title">Register Now</h2>
        <p class="registration-subtitle">Join hundreds of professionals at this premier event</p>
        <form id="reg-form" class="registration-form">
            <div class="form-row">
                <div class="form-group">
                    <label for="full_name">Full Name</label>
                    <input type="text" id="full_name" name="full_name" required>
                </div>
                <div class="form-group">
                    <label for="email">Email Address</label>
                    <input type="email" id="email" name="email" required>
                </div>
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label for="company">Company/Organization</label>
                    <input type="text" id="company" name="company">
                </div>
                <div class="form-group">
                    <label for="title">Job Title</label>
                    <input type="text" id="title" name="title">
                </div>
            </div>
            <div id="dynamic-fields"></div>
            <button type="submit" id="submit-btn" class="registration-cta">Complete Registration</button>
            <p id="form-error" class="form-error"></p>
        </form>
        <div id="success" class="registration-success">
            <h3>Registration Successful!</h3>
            <p>Thank you for registering. Check your email for confirmation and event details.</p>
        </div>
    `;

    // Process additional sections from landing page if using unlayer design
    const additionalSectionsHtml = landingPage && landingPage.unlayer_design ? landingPage.unlayer_design : '';

    // Return the complete HTML document with all values substituted.
    // This is the pre-event_pages fallback and its copy is fixed English, so it
    // gets direction and language only — an event still on this renderer has no
    // Arabic page. Migrating it to the page builder is what gives it one.
    return `
    <!DOCTYPE html>
    <html lang="${escapeHtml(event.locale || 'en')}" dir="${event.rtl ? 'rtl' : 'ltr'}">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${escapeHtml(event.title)}</title>
        <style>
        ${landingPage && landingPage.unlayer_design ? '' : DEFAULT_CSS}
        </style>
    </head>
    <body>
        <!-- Hero Section with Background Video/Image -->
        <section class="hero" id="hero">
            <div class="hero-overlay"></div>
            <div class="hero-content">
                <div class="hero-badge">Registration Open</div>
                <h1 class="hero-title">${escapeHtml(event.title)}</h1>
                <p class="hero-tagline">${escapeHtml(eventTagline)}</p>
                <div class="hero-details">
                    <div class="detail-item">
                        <span class="detail-icon">📅</span>
                        <span class="detail-text">${escapeHtml(eventDate)} ${escapeHtml(eventTime)}</span>
                    </div>
                    <div class="detail-item">
                        <span class="detail-icon">📍</span>
                        <span class="detail-text">${escapeHtml(eventLocation)}</span>
                    </div>
                </div>
                <button class="hero-cta" id="register-btn">Register Now</button>
            </div>
        </section>

        <!-- Event Highlights Section -->
        <section class="highlights" id="highlights">
            <div class="container">
                <h2 class="section-title">Event Highlights</h2>
                <div class="highlights-grid">
                    ${highlightsHtml}
                </div>
            </div>
        </section>

        <!-- Agenda Section -->
        <section class="agenda" id="agenda">
            <div class="container">
                <h2 class="section-title">Agenda & Sessions</h2>
                <div class="agenda-tabs">
                    ${tabsHtml}
                </div>
                <div class="agenda-content">
                    ${daysHtml}
                </div>
            </div>
        </section>

        <!-- Speakers Section -->
        <section class="speakers" id="speakers">
            <div class="container">
                <h2 class="section-title">Featured Speakers</h2>
                <div class="speakers-grid">
                    ${speakersHtml}
                </div>
            </div>
        </section>

        <!-- Sponsors Section -->
        <section class="sponsors" id="sponsors">
            <div class="container">
                <h2 class="section-title">Our Sponsors</h2>
                <div class="sponsors-logos">
                    ${sponsorsHtml}
                </div>
            </div>
        </section>

        <!-- Location/Map Section -->
        <section class="location" id="location">
            <div class="container">
                <h2 class="section-title">Event Location</h2>
                <div class="map-container">
                    ${eventMapIframe}
                </div>
                <div class="location-details">
                    <h3>${escapeHtml(event.venue_name || '')}</h3>
                    <p class="location-address">${escapeHtml(event.venue_city || '')}</p>
                    <p class="location-details-text">${escapeHtml(event.venue_address || '')}</p>
                </div>
            </div>
        </section>

        <!-- Registration Form Section -->
        <section class="registration" id="registration">
            <div class="container">
                ${registrationFormHtml}
            </div>
        </section>

        ${additionalSectionsHtml}

        <!-- Footer -->
        <footer class="footer">
            <div class="container">
                <div class="footer-content">
                    ${showsPoweredBy(event.tenant_id) ? '<div class="footer-logo">Powered by evenclo.</div>' : ''}
                    <div class="footer-links">
                        <a href="#">Privacy Policy</a>
                        <a href="#">Terms of Service</a>
                        <a href="#">Contact Us</a>
                    </div>
                </div>
            </div>
        </footer>
        <script>
        ${landingPage && landingPage.unlayer_design ? '' : DEFAULT_JS}
        </script>
    </body>
    </html>
    `;
}

function escapeCss(value, fallback) {
  // Hex colors only contain #0-9a-fA-F, but defensively strip anything
  // that isn't a valid hex-color character to prevent CSS injection if
  // primary_color/accent_color ever contained unexpected input.
  const cleaned = String(value).replace(/[^#0-9a-fA-F]/g, '');
  return cleaned || fallback;
}

function escapeHtml(str) {
  if (str == null) return '';
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}