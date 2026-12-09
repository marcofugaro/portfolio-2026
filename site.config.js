export default {
  url: 'https://marcofuga.ro',
  name: 'Marco Fugaro',
  role: 'Creative developer',
  description: 'Marco Fugaro is a creative developer making real-time graphics for the web with three.js and WebGPU.',
  // Inline Markdown: **bold**, _italic_ and [links](https://…) work here.
  intro: "Hi, I'm Marco, I make real-time graphics for the web: lighting, simulations and shaders that run right in your browser.",
  // Shown in yellow and black: any photo works, in colour or not.
  portrait: { src: '/images/portrait.svg', alt: 'Portrait of Marco Fugaro' },
  // icon: x, github or linkedin (scripts/lib/icons.js); without one the label is shown as text.
  links: [
    { label: 'X', icon: 'x', href: 'https://x.com/marco_fugaro' },
    { label: 'GitHub', icon: 'github', href: 'https://github.com/marcofugaro' },
    { label: 'LinkedIn', icon: 'linkedin', href: 'https://www.linkedin.com/in/marcofugaro/' },
  ],
  projectsLede: 'Experiments, demos and tools, mostly real-time 3D in the browser.',
  articlesLede: 'Notes on rendering, the web and the things I build.',
  // How many of each the home page lists.
  home: { projects: 3, articles: 3 },
}
