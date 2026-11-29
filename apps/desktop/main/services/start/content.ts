import type { AnnouncementItem, CarouselItem } from '@vamtidy/contracts'

const ANNOUNCEMENTS: readonly AnnouncementItem[] = [
  {
    id: 'start-page-local',
    titleKey: 'pages.start.announcements.startPageTitle',
    bodyKey: 'pages.start.announcements.startPageBody',
    publishedAt: '2026-11-25T00:00:00.000Z',
    route: '/more/about',
    source: 'local'
  },
  {
    id: 'local-resource-management',
    titleKey: 'pages.start.announcements.localTitle',
    bodyKey: 'pages.start.announcements.localBody',
    publishedAt: '2026-11-25T00:00:00.000Z',
    route: '/resources/libraryDir',
    source: 'local'
  }
]

const CAROUSEL: readonly CarouselItem[] = [
  {
    id: 'guide',
    titleKey: 'pages.start.carousel.guideTitle',
    descriptionKey: 'pages.start.carousel.guideBody',
    actionLabelKey: 'pages.start.carousel.guideAction',
    route: '/more/about',
    tone: 'rose'
  },
  {
    id: 'folders',
    titleKey: 'pages.start.carousel.foldersTitle',
    descriptionKey: 'pages.start.carousel.foldersBody',
    actionLabelKey: 'pages.start.carousel.foldersAction',
    route: '/resources/libraryDir',
    tone: 'violet'
  }
]

export function getStartAnnouncements(): AnnouncementItem[] {
  return ANNOUNCEMENTS.map((item) => ({ ...item }))
}

export function getStartCarousel(): CarouselItem[] {
  return CAROUSEL.map((item) => ({ ...item }))
}
