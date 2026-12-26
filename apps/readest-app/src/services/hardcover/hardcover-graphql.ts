export const QUERY_GET_USER_ID = `
query GetUserId {
  me {
    id
    username
    account_privacy_setting_id
  }
}
`;

// Ranked book ids only; the rows are hydrated by QUERY_GET_BOOKS so the client
// never depends on the shape of the search index's documents.
export const QUERY_SEARCH_BOOKS = `
query SearchBooks($query: String!) {
  search(query: $query, query_type: "Book", per_page: 20, page: 1) {
    ids
  }
}
`;

export const QUERY_GET_EDITION = `
query GetEdition($isbn: [String!]!, $user_id: Int!) {
  editions(
    where: { _or: [ { asin: { _in: $isbn } }, { isbn_10: { _in: $isbn } }, { isbn_13: { _in: $isbn } } ] }
    limit: 1
  ) {
    id
    pages
    reading_format_id
    book {
      id
      title
      pages
      user_books(where: { user_id: { _eq: $user_id } }) {
        id
        status_id
        edition {
          id
          pages
          reading_format_id
          audio_seconds
        }
        user_book_reads(
          where: { finished_at: { _is_null: true } }
          order_by: { started_at: desc }
          limit: 1
        ) {
          id
          started_at
          progress_pages
          progress_seconds
          edition {
            id
            pages
            reading_format_id
            audio_seconds
          }
        }
      }
    }
  }
}
`;

// Hydrates search hits (and a stored link) in one request. `_in` does not keep
// the search ranking, so the client re-sorts by its id list. `editions` selects
// the most-read non-audio edition; an empty list means the book has no
// readable edition (audiobook-only, reading_format_id 2) and must not receive
// text progress.
export const QUERY_GET_BOOKS = `
query GetBooks($ids: [Int!]!, $user_id: Int!) {
  books(where: { id: { _in: $ids } }) {
    id
    title
    pages
    release_year
    users_read_count
    cached_image
    cached_contributors
    editions(
      where: {
        _or: [{ reading_format_id: { _is_null: true } }, { reading_format_id: { _neq: 2 } }]
      }
      order_by: { users_count: desc_nulls_last }
      limit: 1
    ) {
      id
      pages
      reading_format_id
    }
    user_books(where: { user_id: { _eq: $user_id } }) {
      id
      status_id
      edition {
        id
        pages
        reading_format_id
        audio_seconds
      }
      user_book_reads(
        where: { finished_at: { _is_null: true } }
        order_by: { started_at: desc }
        limit: 1
      ) {
        id
        started_at
        progress_pages
        progress_seconds
        edition {
          id
          pages
          reading_format_id
          audio_seconds
        }
      }
    }
  }
}
`;

export const MUTATION_INSERT_USER_BOOK = `
mutation InsertUserBook($object: UserBookCreateInput!) {
  insert_user_book(object: $object) {
    error
    user_book {
      id
      user_book_reads(
        where: { finished_at: { _is_null: true } }
        order_by: { started_at: desc }
        limit: 1
      ) {
        id
        started_at
      }
    }
  }
}
`;

export const MUTATION_UPDATE_USER_BOOK = `
mutation UpdateUserBook($user_book_id: Int!, $object: UserBookUpdateInput!) {
  update_user_book(id: $user_book_id, object: $object) {
    id
    error
    user_book {
      user_book_reads(
        where: { finished_at: { _is_null: true } }
        order_by: { started_at: desc }
        limit: 1
      ) {
        id
        started_at
      }
    }
  }
}
`;

// A read on an audiobook edition records seconds listened; any other edition, pages.
export type ReadProgressField = 'progress_pages' | 'progress_seconds';

export const mutationInsertRead = (field: ReadProgressField) => `
mutation InsertRead($user_book_id: Int!, $edition_id: Int, $${field}: Int!, $started_at: date!) {
  insert_user_book_read(
    user_book_id: $user_book_id
    user_book_read: {
      edition_id: $edition_id
      ${field}: $${field}
      started_at: $started_at
    }
  ) { id error }
}
`;

export const mutationUpdateRead = (field: ReadProgressField) => `
mutation UpdateRead($id: Int!, $${field}: Int!, $edition_id: Int, $started_at: date!) {
  update_user_book_read(
    id: $id
    object: {
      edition_id: $edition_id
      started_at: $started_at
      ${field}: $${field}
    }
  ) { id error }
}
`;

export const MUTATION_INSERT_JOURNAL = `
mutation InsertReadingJournal(
  $book_id: Int!, $edition_id: Int, $event: String!, $entry: String!,
  $action_at: date, $page: Int!, $possible: Int!, $percent: Float!, $privacy_setting_id: Int!
) {
  insert_reading_journal(
    object: {
      book_id: $book_id
      edition_id: $edition_id
      event: $event
      privacy_setting_id: $privacy_setting_id
      entry: $entry
      tags: { category: "", spoiler: false, tag: "" }
      action_at: $action_at
      metadata: {
        position: { type: pages, value: $page, possible: $possible, percent: $percent }
      }
    }
  ) { errors id }
}
`;

export const MUTATION_UPDATE_JOURNAL = `
mutation UpdateReadingJournal(
  $id: Int!,
  $event: String!,
  $entry: String!,
  $action_at: date,
  $page: Int!,
  $possible: Int!,
  $percent: Float!
) {
  update_reading_journal(
    id: $id
    object: {
      event: $event
      entry: $entry
      tags: { category: "", spoiler: false, tag: "" }
      action_at: $action_at
      metadata: {
        position: { type: pages, value: $page, possible: $possible, percent: $percent }
      }
    }
  ) { errors id }
}
`;

// The reader's notes and quotes for a book, oldest first. Hardcover returns at
// most 100 rows a query.
export const QUERY_GET_JOURNAL_ENTRIES = `
query GetJournalEntries($user_id: Int!, $book_id: Int!, $limit: Int!, $offset: Int!) {
  reading_journals(
    where: {
      user_id: { _eq: $user_id }
      book_id: { _eq: $book_id }
      event: { _in: ["note", "quote"] }
    }
    order_by: { id: asc }
    limit: $limit
    offset: $offset
  ) { id event entry metadata }
}
`;
