'use client';

import { AppBar } from '@/components/AppBar';
import { Footer } from '@/components/Footer';
import { LANDING_NAV_ITEMS } from '@/lib/navigation';
import { HeroSection } from './HeroSection';
import { ProblemSection } from './ProblemSection';
import { SolutionSection } from './SolutionSection';
import { FeaturesSection } from './FeaturesSection';
import { TestimonialSection } from './TestimonialSection';
import { FAQSection } from './FAQSection';
import { CTASection } from './CTASection';

export function LandingPage() {
    return (
        <div className="min-h-screen overflow-x-hidden bg-background">
            {/* Navigation - no login button */}
            <AppBar navItems={LANDING_NAV_ITEMS} showLoginLink={false} />

            {/* Hero Section */}
            <HeroSection />

            {/* Problem Section */}
            <ProblemSection />

            {/* Solution Section */}
            <SolutionSection />

            {/* Features Section */}
            <FeaturesSection />

            {/* Testimonial Section */}
            <TestimonialSection />

            {/* FAQ Section */}
            <FAQSection />

            {/* CTA Section */}
            <CTASection />

            {/* Footer */}
            <Footer />
        </div>
    );
}
