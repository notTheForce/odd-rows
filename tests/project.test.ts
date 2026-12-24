import { expect, test } from 'claude-code/testing'

import { onlyReads } from '../hooks/dbt'
import { joinedFrom, modelFolders, parents, readsFrom } from '../hooks/project'

test('the model folders are read however they are written', () => {
  expect(modelFolders('name: shop\nmodel-paths: ["models"]\n')).toEqual(['models'])
  expect(modelFolders("model-paths: ['models', 'reports' ]\n")).toEqual(['models', 'reports'])
  expect(modelFolders('model-paths:\n  - models\n  - "more/reports"\nseed-paths: ["seeds"]\n')).toEqual(['models', 'more/reports'])
  expect(modelFolders('name: shop\r\nmodel-paths: [ models ]\r\n')).toEqual(['models'])
  expect(modelFolders('name: shop\n')).toEqual(['models'])
})

test('a model names its tables in several ways, and its own steps are not tables', () => {
  const sql = `
    -- from old_table
    with orders as (select * from {{ ref('stg_orders') }}),
    stores as (select * from {{ source("shop", "raw_stores") }}), totals as (
      select store_id, sum(x) from orders join stores using (store_id) group by 1
    )
    select * from totals left join main.raw_targets t using (store_id), unnest(t.days)
    /* join secret_table */`
  expect(readsFrom(sql)).toEqual(['stg_orders', 'raw_stores', 'raw_targets'])
  expect(readsFrom("SELECT * FROM {{source('airbnb','reviews')}}")).toEqual(['reviews'])
  expect(readsFrom("select * from {{ ref('other_package', 'dim_dates') }}")).toEqual(['dim_dates'])
})

test('the tables a model reads directly come with the Jinja that names them', () => {
  const sql = `select * from {{ ref("stg_orders") }} o join {{ source('shop', 'raw_stores') }} s using (store_id)
    join {{ ref('other_package', 'dim_dates') }} d on d.day = o.day join {{ ref('stg_orders') }} again using (id)`
  expect(parents(sql)).toEqual([
    { name: 'stg_orders', code: "ref('stg_orders')" }, { name: 'raw_stores', code: "source('shop', 'raw_stores')" },
    { name: 'dim_dates', code: "ref('other_package', 'dim_dates')" },
  ])
  expect(joinedFrom(sql)?.name).toBe('stg_orders')
  expect(joinedFrom("select * from {{ ref('a') }} left join {{ ref('b') }} using (id)")).toBeNull()
  expect(joinedFrom("select * from {{ ref('a') }} join {{ ref('b') }} using (id) where not is_deleted")).toBeNull()
})

test('a query that should find bad rows can only read', () => {
  const fine = [
    "select * from {{ ref('orders') }} where price = 0;", 'with a as (select 1 as n) select * from a',
    "-- April twice\nselect * from {{ source(\"shop\", 'raw_orders') }} join {{ ref('core', 'stores', v=2) }} using (id)",
    "select updated_at, deleted from {{ ref('orders') }} where status in ('delete', 'create')",
  ]
  const refused = [
    'drop table orders', 'select 1) as a; drop table orders; select count(*) from (select 1', "select 1 {{ run_query('drop table orders') }}",
    '{% do adapter.drop_relation(x) %} select 1', 'with gone as (delete from orders returning *) select * from gone', "select '{{ env_var(\"KEY\") }}'",
    "-- '\nselect 1; drop table orders; --'",
  ]
  expect(fine.filter(query => !onlyReads(query))).toEqual([])
  expect(refused.filter(onlyReads)).toEqual([])
})
