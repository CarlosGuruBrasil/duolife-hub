import Image from 'next/image';
import Link from 'next/link';
import { Mail, MapPin, Phone } from 'lucide-react';
import FloatingWhatsApp from '@/components/site/FloatingWhatsApp';

const links = [
  ['Quem Somos', '/quem-somos'],
  ['Soluções', '/solucoes'],
  ['Nossas Unidades', '/unidades'],
  ['Seja Parceiro', '/seja-parceiro'],
  ['Contato', '/contato'],
];

const socials = [
  { label: 'Instagram', href: 'https://www.instagram.com/duolife.hub' },
  { label: 'LinkedIn', href: 'https://www.linkedin.com/company/duolifehub/' },
];

export default function Footer() {
  return (
    <>
      <footer className="bg-[var(--primary-dark)] text-white/70 py-20 border-t border-white/5 relative z-10">
        <div className="w-[min(92%,1800px)] mx-auto px-6">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-12">
            
            <div className="md:col-span-5 text-left">
              <Image
                src="/logo-horizontal.png"
                alt="DuoLife Hub de Negócios"
                width={170}
                height={45}
                className="mb-6 h-9 w-auto object-contain filter brightness-0 invert"
              />
              <p className="text-white/60 text-sm leading-relaxed max-w-sm">
                Assessoria estratégica para corretores e consultores em saúde, seguros e benefícios corporativos. Desde 1995 unindo técnica, agilidade e excelência.
              </p>
              <div className="mt-6 flex flex-wrap gap-3">
                {socials.map((social) => (
                  <a
                    className="bg-white/5 hover:bg-[var(--brand-sage)]/20 text-white/80 hover:text-[var(--brand-sage)] rounded-full px-5 py-2 text-xs font-black transition-colors border border-white/5"
                    href={social.href}
                    key={social.href}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {social.label}
                  </a>
                ))}
              </div>
            </div>

            <div className="md:col-span-3 text-left">
              <h4 className="text-white font-extrabold text-sm uppercase tracking-wider mb-6">Navegação</h4>
              <ul className="space-y-3 text-sm">
                {links.map(([label, href]) => (
                  <li key={href}>
                    <Link className="hover:text-[var(--brand-sage)] transition-colors" href={href}>
                      {label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>

            <div className="md:col-span-4 text-left">
              <h4 className="text-white font-extrabold text-sm uppercase tracking-wider mb-6">Atendimento</h4>
              <p className="text-white/60 text-sm mb-4">
                Segunda a sexta, das 8h30 às 18h.
              </p>
              <ul className="space-y-3 text-sm">
                <li>
                  <a className="flex items-center gap-2.5 hover:text-[var(--brand-sage)] transition-colors" href="tel:+5547996486081">
                    <Phone size={14} className="text-[var(--brand-sage)]" /> (47) 99648-6081
                  </a>
                </li>
                <li>
                  <a className="flex items-center gap-2.5 hover:text-[var(--brand-sage)] transition-colors" href="mailto:comercial@duolife.net.br">
                    <Mail size={14} className="text-[var(--brand-sage)]" /> comercial@duolife.net.br
                  </a>
                </li>
                <li className="flex items-center gap-2.5 text-[#7fa8b2]">
                  <MapPin size={14} /> Joinville e Florianópolis
                </li>
              </ul>
            </div>

          </div>

          <div className="mt-16 pt-8 border-t border-white/5 flex flex-col md:flex-row items-center justify-between text-xs text-white/55 gap-4">
            <span>© {new Date().getFullYear()} DuoLife Hub de Negócios. CNPJ 00.698.913/0001-23.</span>
            <span>Santa Catarina, Brasil.</span>
          </div>
        </div>
      </footer>

      <FloatingWhatsApp />
    </>
  );
}
