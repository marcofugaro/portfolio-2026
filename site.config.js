export default {
  url: 'https://marcofuga.ro',
  name: 'Marco Fugaro',
  role: 'Graphics engineer',
  description: 'Marco Fugaro is a graphics engineer specialized in web technologies.',
  // Inline Markdown: **bold**, _italic_ and [links](https://…) work here.
  intro: "Hi, I'm Marco, a graphics engineer specialized in web technologies.<br>I also make fun 3D demos.",
  // Shown in yellow and black: any photo works, in colour or not.
  portrait: { src: '/images/me.jpeg', alt: 'Portrait of Marco Fugaro' },
  // icon: x, github or linkedin (scripts/lib/icons.js); without one the label is shown as text.
  links: [
    { label: 'X', icon: 'x', href: 'https://x.com/marco_fugaro' },
    { label: 'GitHub', icon: 'github', href: 'https://github.com/marcofugaro' },
    { label: 'LinkedIn', icon: 'linkedin', href: 'https://www.linkedin.com/in/marcofugaro/' },
  ],
  projectsLede: '',
  articlesLede: '',
  // How many of each the home page lists.
  home: { projects: 5, articles: 3 },
}
