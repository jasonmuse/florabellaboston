// Florabella homepage: the photos and the stand's details. THE ONE FILE TO CHANGE.
// To use new photos (Dr Phil's own or professional ones): drop them in img/ and change the file names below.
// Now: the photo Florabella Boston posted of its own stand on its Google Maps listing (Jun 2026), and crops of it
// Never customer uploads.
window.FLORABELLA_HOME = {
  // the big photo behind the name: light mode, dark mode (the same file twice is fine)
  hero: {
    light: { src: 'img/stand.webp', alt: 'The Florabella stand on Washington Street: yellow striped awning, sunflower sign, buckets of flowers' },
    dark: { src: 'img/stand.webp', alt: 'The Florabella stand on Washington Street' }
  },
  // "Around the stand" strip: any number of photos
  gallery: [
    { src: 'img/stand.webp', caption: 'The stand on Washington Street', alt: 'Florabella flower stand on Washington Street: yellow striped awning, a flower sign spelling Florabella, cut flowers and potted plants' },
    { src: 'img/stand-flowers.webp', caption: 'Sunflowers, succulents and plants by the pot', alt: 'Sunflowers beside shelves of potted succulents, cacti and plants at the Florabella stand' },
    { src: 'img/stand-counter.webp', caption: 'Crafted by nature, curated by us', alt: 'The yellow Florabella counter with small bouquets on top and buckets of cut flowers beside it' }
  ],
  credits: [
    { what: 'Stand photos', who: 'Florabella Boston', license: 'posted by the shop on Google Maps', url: 'https://www.google.com/maps/search/?api=1&query=Florabella%20boston%20445%20Washington%20St%20Boston' }
  ],
  // the stand, from its Google Maps listing. Hours, pickup and delivery stay off the site until the shop confirms them.
  // The phone number is written in index.html.
  where: '445 Washington St, Downtown Crossing',
  maps: 'Florabella boston, 445 Washington St, Boston, MA 02108',
  slogan: 'Crafted by nature, curated by us'
};
